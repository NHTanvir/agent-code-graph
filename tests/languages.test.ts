import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { cacheDir, grammarPath, loadGrammar, sha256 } from "../src/grammars.ts";
import { CodeIndex } from "../src/index.ts";
import { BUILTIN_LANGUAGES } from "../src/languages.ts";
import { CliError } from "../src/types.ts";
import { tmp, write } from "./helpers.ts";

const PYTHON = BUILTIN_LANGUAGES.find((l) => l.name === "python") as (typeof BUILTIN_LANGUAGES)[number];
// Read before any test swaps AGENT_CODE_GRAPH_CACHE; the global setup has already fetched it.
const PYTHON_BYTES = readFileSync(
  join(process.env.AGENT_CODE_GRAPH_CACHE ?? "", "grammars", `${PYTHON.sha256}.wasm`),
);
const pythonBytes = (): Buffer => PYTHON_BYTES;

const ELIXIR = {
  name: "elixir",
  ext: [".ex", ".exs"],
  wasmUrl:
    "https://github.com/elixir-lang/tree-sitter-elixir/releases/download/v0.3.5/tree-sitter-elixir.wasm",
  sha256: "1818ae0d7343f880abb0b7932c9a815f09896ca67b3e126096a2dd7677d1477b",
  tagsQuery: "queries/elixir-tags.scm",
};

const ELIXIR_SOURCE = `defmodule Shop.Cart do
  def add_item(cart, item) do
    helper(cart, item)
  end

  defp helper(c, i), do: [i | c]
end
`;

let servers: Server[] = [];
afterEach(() => {
  for (const server of servers) server.close();
  servers = [];
});

function serve(body: Buffer, status = 200): Promise<string> {
  return new Promise((resolve) => {
    const server = createServer((_req, res) => {
      res.writeHead(status);
      res.end(body);
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/g.wasm`),
    );
  });
}

async function withCache<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const before = process.env.AGENT_CODE_GRAPH_CACHE;
  const dir = tmp("agcg-cache-");
  process.env.AGENT_CODE_GRAPH_CACHE = dir;
  try {
    return await fn(dir);
  } finally {
    process.env.AGENT_CODE_GRAPH_CACHE = before;
  }
}

function elixirProject(): string {
  const root = tmp("agcg-ex-");
  mkdirSync(join(root, "queries"));
  copyFileSync("tests/fixtures/elixir/elixir-tags.scm", join(root, "queries", "elixir-tags.scm"));
  write(root, {
    "lib/cart.ex": ELIXIR_SOURCE,
    "agent-code-graph.json": JSON.stringify({ languages: [ELIXIR] }),
  });
  return root;
}

describe("a user language entry needs no new release", () => {
  it("indexes Elixir from the real grammar release, pinned by sha256", async () => {
    const index = await CodeIndex.open(elixirProject());
    expect(await index.refresh()).toMatchObject({ files: 1, parsed: 1 });
    expect(index.findSymbol("Shop.Cart")).toMatchObject([{ kind: "module", path: "lib/cart.ex", line: 1 }]);
    expect(index.findSymbol("add_item")).toMatchObject([{ kind: "function", line: 2 }]);
    expect(index.findSymbol("helper")).toMatchObject([{ kind: "function", line: 6 }]);
    expect(index.findReferences("helper").map((r) => r.line)).toContain(3);
  });

  it("drops tags inside @ignore ranges, so keywords like def are not references", async () => {
    const index = await CodeIndex.open(elixirProject());
    await index.refresh();
    for (const keyword of ["def", "defp", "defmodule"]) expect(index.findReferences(keyword)).toEqual([]);
  });

  it("loads a grammar from a relative local path and maps a new extension", async () => {
    const root = tmp("agcg-local-");
    mkdirSync(join(root, "grammars"));
    writeFileSync(join(root, "grammars", "py.wasm"), pythonBytes());
    mkdirSync(join(root, "queries"));
    copyFileSync("queries/python-tags.scm", join(root, "queries", "snake-tags.scm"));
    write(root, {
      "tool.snk": "def slither():\n    return 1\n",
      "agent-code-graph.json": JSON.stringify({
        languages: [
          {
            name: "snake",
            ext: [".snk"],
            wasmUrl: "./grammars/py.wasm",
            sha256: PYTHON.sha256,
            tagsQuery: "queries/snake-tags.scm",
          },
        ],
      }),
    });
    const index = await CodeIndex.open(root, { offline: true });
    await index.refresh();
    expect(index.findSymbol("slither")).toMatchObject([{ path: "tool.snk", kind: "function" }]);
  });

  it("rejects a tags query that does not fit its grammar, naming the language", async () => {
    const root = tmp("agcg-badq-");
    mkdirSync(join(root, "queries"));
    writeFileSync(join(root, "queries", "bad.scm"), "(no_such_node) @name @definition.function\n");
    write(root, {
      "a.py": "def f():\n    pass\n",
      "agent-code-graph.json": JSON.stringify({
        languages: [
          {
            name: "python",
            ext: [".py"],
            wasmUrl: PYTHON.wasmUrl,
            sha256: PYTHON.sha256,
            tagsQuery: "queries/bad.scm",
          },
        ],
      }),
    });
    const index = await CodeIndex.open(root, { offline: true });
    await expect(index.refresh()).rejects.toMatchObject({
      code: 2,
      message: expect.stringContaining('language "python": its tags query does not fit its grammar'),
    });
  });

  it("reports a missing query file clearly", async () => {
    const root = tmp("agcg-noq-");
    write(root, {
      "a.py": "x = 1\n",
      "agent-code-graph.json": JSON.stringify({
        languages: [
          {
            name: "python",
            ext: [".py"],
            wasmUrl: PYTHON.wasmUrl,
            sha256: PYTHON.sha256,
            tagsQuery: "nope.scm",
          },
        ],
      }),
    });
    await expect((await CodeIndex.open(root, { offline: true })).refresh()).rejects.toMatchObject({
      code: 2,
      message: expect.stringContaining("cannot read tags query"),
    });
  });
});

describe("grammar integrity", () => {
  it("rejects a download whose sha256 does not match and caches nothing", async () => {
    await withCache(async (dir) => {
      const url = await serve(Buffer.from("this is not the grammar you pinned"));
      const entry = { ...PYTHON, wasmUrl: url };
      const failure = await loadGrammar(entry, { offline: false, baseDir: "." }).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(CliError);
      expect((failure as CliError).code).toBe(3);
      expect((failure as CliError).message).toContain(`expected ${PYTHON.sha256}`);
      expect((failure as CliError).message).toContain(
        `got      ${sha256(Buffer.from("this is not the grammar you pinned"))}`,
      );
      expect(existsSync(join(dir, "grammars")) ? readdirSync(join(dir, "grammars")) : []).toEqual([]);
    });
  });

  it("downloads once, verifies, and then needs no network", async () => {
    await withCache(async () => {
      const url = await serve(pythonBytes());
      const entry = { ...PYTHON, wasmUrl: url };
      const bytes = await loadGrammar(entry, { offline: false, baseDir: "." });
      expect(sha256(bytes)).toBe(PYTHON.sha256);
      for (const server of servers) server.close();
      expect(sha256(await loadGrammar(entry, { offline: false, baseDir: "." }))).toBe(PYTHON.sha256);
      expect(readdirSync(join(cacheDir(), "grammars"))).toEqual([`${PYTHON.sha256}.wasm`]);
    });
  });

  it("reports an HTTP error and an unreachable host with exit code 3", async () => {
    await withCache(async () => {
      const url = await serve(Buffer.from("nope"), 404);
      await expect(
        loadGrammar({ ...PYTHON, wasmUrl: url }, { offline: false, baseDir: "." }),
      ).rejects.toMatchObject({ code: 3, message: expect.stringContaining("HTTP 404") });
      await expect(
        loadGrammar({ ...PYTHON, wasmUrl: "http://127.0.0.1:1/g.wasm" }, { offline: false, baseDir: "." }),
      ).rejects.toMatchObject({ code: 3 });
    });
  });

  it("a cache entry whose bytes were tampered with is ignored and re-verified", async () => {
    await withCache(async () => {
      const url = await serve(pythonBytes());
      const entry = { ...PYTHON, wasmUrl: url };
      await loadGrammar(entry, { offline: false, baseDir: "." });
      writeFileSync(grammarPath(entry), "tampered");
      expect(sha256(await loadGrammar(entry, { offline: false, baseDir: "." }))).toBe(PYTHON.sha256);
      expect(sha256(readFileSync(grammarPath(entry)))).toBe(PYTHON.sha256);
    });
  });

  it("offline uses the cache, or fails clearly with the fix", async () => {
    await withCache(async () => {
      await expect(loadGrammar(PYTHON, { offline: true, baseDir: "." })).rejects.toMatchObject({
        code: 3,
        message: expect.stringContaining("--offline is set. Run: agent-code-graph grammars fetch"),
      });
      const url = await serve(pythonBytes());
      await loadGrammar({ ...PYTHON, wasmUrl: url }, { offline: false, baseDir: "." });
      expect(sha256(await loadGrammar(PYTHON, { offline: true, baseDir: "." }))).toBe(PYTHON.sha256);
    });
  });

  it("an unreadable local grammar path is a grammar error", async () => {
    await expect(
      loadGrammar(
        { ...PYTHON, sha256: "1".repeat(64), wasmUrl: "./missing.wasm" },
        { offline: false, baseDir: tmp() },
      ),
    ).rejects.toMatchObject({ code: 3 });
  });
});

describe("agent-code-graph.json", () => {
  const configError = (value: unknown) => {
    const root = tmp("agcg-cfg-");
    writeFileSync(
      join(root, "agent-code-graph.json"),
      typeof value === "string" ? value : JSON.stringify(value),
    );
    return () => loadConfig(root);
  };
  const language = {
    name: "elixir",
    ext: [".ex"],
    wasmUrl: "x.wasm",
    sha256: "a".repeat(64),
    tagsQuery: "q.scm",
  };

  it("a missing file means defaults", () => {
    expect(loadConfig(tmp())).toEqual({ paths: [], exclude: [], languages: [] });
  });

  it.each([
    ["not json", "{oops", "not valid JSON"],
    ["array", "[]", "must contain a JSON object"],
    ["unknown key", { pathz: [] }, 'unknown key "pathz"'],
    ["paths type", { paths: "x" }, '"paths" must be an array of strings'],
    ["language not object", { languages: [1] }, "languages[0] must be an object"],
    ["language name", { languages: [{ ...language, name: "Elixir!" }] }, "languages[0].name"],
    ["ext dot", { languages: [{ ...language, ext: ["ex"] }] }, "start with a dot"],
    ["wasmUrl", { languages: [{ ...language, wasmUrl: "" }] }, "languages[0].wasmUrl"],
    ["sha256", { languages: [{ ...language, sha256: "abc" }] }, "languages[0].sha256"],
    ["tagsQuery", { languages: [{ ...language, tagsQuery: [] }] }, "languages[0].tagsQuery"],
  ])("rejects %s with a message naming the field", (_label, value, fragment) => {
    expect(configError(value)).toThrowError(
      expect.objectContaining({ code: 2, message: expect.stringContaining(fragment) }),
    );
  });

  it("accepts a full valid entry", () => {
    const root = tmp();
    writeFileSync(
      join(root, "agent-code-graph.json"),
      JSON.stringify({ paths: ["../x"], exclude: ["**/dist/**"], languages: [language] }),
    );
    expect(loadConfig(root).languages[0]).toMatchObject({ name: "elixir", tagsQuery: ["q.scm"] });
  });
});
