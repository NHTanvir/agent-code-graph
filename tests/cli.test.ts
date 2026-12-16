import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";
import { COMMANDS } from "../src/commands.ts";
import { VERSION } from "../src/version.ts";
import { capture, makeRepo, PY, tmp, write } from "./helpers.ts";

async function cli(root: string, ...args: string[]) {
  const c = capture(root);
  const code = await main([...args, "--offline"], c.io);
  return { code, out: c.out, err: c.err };
}

describe("exit codes", () => {
  it("0 with results, 1 with none", async () => {
    const root = makeRepo(PY);
    expect(await cli(root, "find", "helper")).toMatchObject({ code: 0, out: ["util.py:1 function helper"] });
    expect(await cli(root, "find", "zzz_missing")).toMatchObject({ code: 1, out: [] });
    expect(await cli(root, "refs", "zzz_missing")).toMatchObject({ code: 1 });
    expect(await cli(root, "outline", "nope.py")).toMatchObject({ code: 1 });
    expect(await cli(root, "impact", "zzz_missing")).toMatchObject({ code: 1 });
  });

  it("2 for usage mistakes, with a message that says what to do", async () => {
    const root = makeRepo(PY);
    const cases: [string[], string][] = [
      [[], "no command given"],
      [["bogus"], 'unknown command "bogus"'],
      [["find"], "needs exactly one name"],
      [["find", "a", "b"], "needs exactly one name"],
      [["find", "a", "--depth", "2"], '--depth does not apply to "find"'],
      [["map", "--budget", "5"], "--budget must be a whole number from 100 to 200000"],
      [["map", "--budget", "lots"], "--budget must be a whole number"],
      [["impact", "x", "--depth", "4"], "--depth must be a whole number from 1 to 3"],
      [["serve"], "serve needs --mcp"],
      [["install"], "install needs --agent claude|codex|gemini"],
      [["install", "--agent", "vim"], "install needs --agent"],
      [["grammars"], "usage: agent-code-graph grammars"],
      [["grammars", "list", "klingon"], "unknown language: klingon"],
      [["--nonsense"], "Unknown option"],
    ];
    for (const [args, message] of cases) {
      const result = await cli(root, ...args);
      expect({ args, code: result.code }).toEqual({ args, code: 2 });
      expect(result.err.join("\n")).toContain(message);
    }
    const missing = await cli(join(root, "nope"), "index");
    expect(missing).toMatchObject({ code: 2 });
  });

  it("3 when a grammar cannot be verified or fetched", async () => {
    const root = tmp();
    write(root, {
      "a.zz": "x\n",
      "queries/q.scm": "(identifier) @name @definition.function\n",
      "agent-code-graph.json": JSON.stringify({
        languages: [
          {
            name: "zz",
            ext: [".zz"],
            wasmUrl: "./missing.wasm",
            sha256: "b".repeat(64),
            tagsQuery: "queries/q.scm",
          },
        ],
      }),
    });
    const result = await cli(root, "index");
    expect(result.code).toBe(3);
    expect(result.err[0]).toContain("cannot read grammar");
  });

  it("2 for a broken agent-code-graph.json", async () => {
    const root = tmp();
    write(root, { "a.py": "x = 1\n", "agent-code-graph.json": "{oops" });
    const result = await cli(root, "index");
    expect(result.code).toBe(2);
    expect(result.err[0]).toContain("agent-code-graph.json: not valid JSON");
  });
});

describe("commands", () => {
  it("index prints counts, then reuses the cache", async () => {
    const root = makeRepo(PY);
    expect((await cli(root, "index")).out).toEqual(["indexed 2 files (parsed 2, from cache 0)"]);
    expect((await cli(root, "index")).out).toEqual(["indexed 2 files (parsed 0, from cache 2)"]);
    expect(JSON.parse((await cli(root, "index", "--json")).out[0] as string)).toMatchObject({ files: 2 });
  });

  it("--json prints rows", async () => {
    const root = makeRepo(PY);
    const result = await cli(root, "find", "Cart", "--json");
    expect(JSON.parse(result.out[0] as string)).toEqual({
      results: [{ root: "main", path: "cart.py", line: 4, kind: "class", name: "Cart" }],
    });
  });

  it("find --kind filters, refs and outline print file:line rows", async () => {
    const root = makeRepo(PY);
    expect((await cli(root, "find", "add", "--kind", "function")).out).toEqual([
      "cart.py:5 function add_item",
    ]);
    expect((await cli(root, "find", "add", "--kind", "class")).code).toBe(1);
    expect((await cli(root, "refs", "helper")).out).toEqual(["cart.py:6 reference helper"]);
    expect((await cli(root, "outline", "cart.py")).out).toEqual([
      "cart.py:4 class Cart",
      "cart.py:5 function add_item",
    ]);
  });

  it("map respects --budget and --focus; impact prints an indented tree", async () => {
    const root = makeRepo(PY);
    const map = await cli(root, "map", "--budget", "100", "--focus", "cart.py");
    expect(map.code).toBe(0);
    expect(map.out.join("\n").split("\n")[0]).toBe("cart.py");
    expect((await cli(root, "impact", "helper")).out).toEqual(["add_item cart.py:5 (calls helper)"]);
    expect(JSON.parse((await cli(root, "map", "--json")).out[0] as string)).toMatchObject({
      files: 2,
      omitted: 0,
    });
  });

  it("prefixes rows with the root when there are extra roots", async () => {
    const parent = tmp();
    write(parent, {
      "app/a.py": "def app_fn():\n    pass\n",
      "lib/b.py": "def lib_fn():\n    pass\n",
      "app/agent-code-graph.json": JSON.stringify({ paths: ["../lib"] }),
    });
    expect((await cli(join(parent, "app"), "find", "lib_fn")).out).toEqual(["lib:b.py:1 function lib_fn"]);
  });

  it("--root points at another folder", async () => {
    const root = makeRepo(PY);
    const c = capture(tmp());
    expect(await main(["find", "helper", "--root", root, "--offline"], c.io)).toBe(0);
  });

  it("grammars list shows state; fetch makes them cached", async () => {
    const root = makeRepo(PY);
    const listed = await cli(root, "grammars", "list");
    expect(listed.out).toHaveLength(12);
    expect(listed.out[0]).toMatch(/^python\s+cached\s+\.py,\.pyi\s+sha256:16108b50df4e$/);
    expect((await cli(root, "grammars", "fetch", "go", "rust")).out.map((l) => l.split(/\s+/)[1])).toEqual([
      "cached",
      "cached",
    ]);
  });

  it("--help lists every command and --version prints the package version", async () => {
    const root = makeRepo(PY);
    const help = (await cli(root, "--help")).out.join("\n");
    for (const command of COMMANDS) expect(help).toContain(command.usage);
    expect(help).toContain("Exit codes:");
    expect((await cli(root, "--version")).out).toEqual([VERSION]);
    expect(VERSION).toBe((JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version);
  });
});

describe("install through the CLI", () => {
  it("prints a diff and writes nothing without --yes, then writes with --yes", async () => {
    const root = tmp();
    const preview = await cli(root, "install", "--agent", "claude");
    expect(preview.code).toBe(0);
    expect(preview.out.join("\n")).toContain('+  "mcpServers": {');
    expect(preview.out.join("\n")).toContain("Nothing written");
    expect(existsSync(join(root, ".mcp.json"))).toBe(false);
    const written = await cli(root, "install", "--agent", "claude", "--yes");
    expect(written.out.at(-1)?.trim()).toBe(`wrote ${join(root, ".mcp.json")}`);
    expect(
      JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8")).mcpServers["agent-code-graph"].args,
    ).toEqual(["-y", "agent-code-graph", "serve", "--mcp"]);
    expect((await cli(root, "install", "--agent", "claude")).out).toEqual([
      `${join(root, ".mcp.json")}: already installed, nothing to change`,
    ]);
  });
});

describe("the built binary", () => {
  it("runs from dist/cli.js with a shebang and returns the exit code", () => {
    const root = makeRepo(PY);
    const bin = resolve("dist/cli.js");
    expect(readFileSync(bin, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
    expect(
      execFileSync(process.execPath, [bin, "find", "helper", "--root", root, "--offline"], {
        encoding: "utf8",
      }),
    ).toBe("util.py:1 function helper\n");
    const miss = spawnSync(process.execPath, [bin, "find", "nothing_here", "--root", root, "--offline"], {
      encoding: "utf8",
    });
    expect(miss.status).toBe(1);
    const bad = spawnSync(process.execPath, [bin, "nonsense"], { encoding: "utf8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('unknown command "nonsense"');
  });
});
