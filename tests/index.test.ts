import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CodeIndex } from "../src/index.ts";
import { git, makeRepo, PY, tmp, write } from "./helpers.ts";

const open = async (root: string) => {
  const index = await CodeIndex.open(root, { offline: true });
  await index.refresh();
  return index;
};

describe("queries", () => {
  it("find: exact, then case-insensitive, then substring; kind filter", async () => {
    const index = await open(
      makeRepo({
        "a.py": "class Cart:\n    def total(self):\n        pass\n\n\ndef cart_total():\n    pass\n",
      }),
    );
    expect(index.findSymbol("Cart").map((r) => r.name)).toEqual(["Cart"]);
    expect(index.findSymbol("cart").map((r) => r.name)).toEqual(["Cart"]);
    expect(index.findSymbol("total").map((r) => r.name)).toEqual(["total"]);
    expect(index.findSymbol("tot", "method").map((r) => r.name)).toEqual([]);
    expect(
      index
        .findSymbol("TOT")
        .map((r) => r.name)
        .sort(),
    ).toEqual(["cart_total", "total"]);
    expect(index.findSymbol("tot", "function").map((r) => r.name)).toEqual(["total", "cart_total"]);
    expect(index.findSymbol("nothing-like-it")).toEqual([]);
  });

  it("rows carry root, path, line, kind and name", async () => {
    const index = await open(makeRepo(PY));
    expect(index.findSymbol("add_item")).toEqual([
      { root: "main", path: "cart.py", line: 5, kind: "function", name: "add_item" },
    ]);
    expect(index.findReferences("helper")).toEqual([
      { root: "main", path: "cart.py", line: 6, kind: "reference", name: "helper" },
    ]);
  });

  it("outline accepts relative and absolute paths", async () => {
    const root = makeRepo(PY);
    const index = await open(root);
    expect(index.outline("util.py").map((r) => `${r.line} ${r.name}`)).toEqual(["1 helper", "5 unused"]);
    expect(index.outline(join(root, "util.py"))).toHaveLength(2);
    expect(index.outline("./util.py")).toHaveLength(2);
    expect(index.outline("missing.py")).toEqual([]);
  });

  it("caps substring matches at 50", async () => {
    const source = Array.from({ length: 80 }, (_, i) => `def handler_${i}():\n    pass\n`).join("\n");
    const index = await open(makeRepo({ "a.py": source }));
    expect(index.findSymbol("handler")).toHaveLength(50);
  });
});

describe("staleness check on every refresh", () => {
  it("sees edited, new and deleted files without a watcher", async () => {
    const root = makeRepo(PY);
    const index = await open(root);
    expect(index.findSymbol("brand_new")).toEqual([]);
    writeFileSync(
      join(root, "util.py"),
      "def helper(item):\n    return item\n\n\ndef brand_new():\n    pass\n",
    );
    write(root, { "extra.py": "def untracked_fn():\n    pass\n" });
    rmSync(join(root, "cart.py"));
    const stats = await index.refresh();
    expect(stats).toMatchObject({ parsed: 2, removed: 1, files: 2 });
    expect(index.findSymbol("brand_new")).toHaveLength(1);
    expect(index.findSymbol("untracked_fn")).toHaveLength(1);
    expect(index.findSymbol("Cart")).toEqual([]);
    expect(await index.refresh()).toMatchObject({ parsed: 0, cached: 0, reused: 2 });
  });

  it("a second refresh with nothing changed parses nothing", async () => {
    const index = await open(makeRepo(PY));
    expect(await index.refresh()).toMatchObject({ parsed: 0, reused: 2 });
  });

  it("staged-but-uncommitted content is indexed", async () => {
    const root = makeRepo(PY);
    write(root, { "staged.py": "def staged_fn():\n    pass\n" });
    git(root, "add", "staged.py");
    expect((await open(root)).findSymbol("staged_fn")).toHaveLength(1);
  });
});

describe("extra roots", () => {
  it("indexes paths from agent-code-graph.json into one graph, labelled by root", async () => {
    const parent = tmp("agcg-multi-");
    write(parent, {
      "app/main.py": "from lib import shared\n\n\ndef run():\n    return shared()\n",
      "shared-lib/lib.py": "def shared():\n    return 1\n",
      "vendor/sdk/sdk.py": "def shared():\n    return 2\n",
      "app/agent-code-graph.json": JSON.stringify({
        paths: ["../shared-lib", "../vendor/sdk"],
        exclude: ["**/ignored/**"],
      }),
      "shared-lib/ignored/skip.py": "def skipped():\n    pass\n",
    });
    const index = await open(join(parent, "app"));
    expect(index.roots.map((r) => r.label)).toEqual(["main", "shared-lib", "sdk"]);
    expect(index.findSymbol("shared").map((r) => `${r.root}:${r.path}`)).toEqual([
      "sdk:sdk.py",
      "shared-lib:lib.py",
    ]);
    expect(index.findSymbol("run")[0]?.root).toBe("main");
    expect(index.findSymbol("skipped")).toEqual([]);
    expect(index.multiRoot).toBe(true);
  });

  it("two extra roots with the same folder name get distinct labels", async () => {
    const parent = tmp("agcg-dup-");
    write(parent, {
      "app/a.py": "x = 1\n",
      "one/lib/a.py": "def one():\n    pass\n",
      "two/lib/a.py": "def two():\n    pass\n",
      "app/agent-code-graph.json": JSON.stringify({ paths: ["../one/lib", "../two/lib"] }),
    });
    const index = await open(join(parent, "app"));
    expect(index.roots.map((r) => r.label)).toEqual(["main", "lib", "lib-2"]);
  });

  it("a missing extra path is a usage error that names it", async () => {
    const root = tmp();
    write(root, { "agent-code-graph.json": JSON.stringify({ paths: ["../nowhere"] }), "a.py": "x = 1\n" });
    await expect(CodeIndex.open(root)).rejects.toMatchObject({
      code: 2,
      message: expect.stringContaining('path "../nowhere" does not exist'),
    });
    await expect(CodeIndex.open(join(root, "nope"))).rejects.toMatchObject({ code: 2 });
  });

  it("a path inside a worktree-less non-git extra root still caches", async () => {
    const parent = tmp("agcg-nogit-");
    mkdirSync(join(parent, "plain"));
    write(parent, {
      "plain/p.py": "def plain_fn():\n    pass\n",
      "app/a.py": "x = 1\n",
      "app/agent-code-graph.json": JSON.stringify({ paths: ["../plain"] }),
    });
    const index = await open(join(parent, "app"));
    expect(index.findSymbol("plain_fn")[0]?.root).toBe("plain");
  });
});
