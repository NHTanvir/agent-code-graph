import { describe, expect, it } from "vitest";
import { impact } from "../src/impact.ts";
import { CodeIndex } from "../src/index.ts";
import { rankFiles, repoMap, significant } from "../src/rank.ts";
import { makeRepo } from "./helpers.ts";

const open = async (files: Record<string, string>) => {
  const index = await CodeIndex.open(makeRepo(files), { offline: true });
  await index.refresh();
  return index;
};

const callers = (n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`user${i}.py`, `def use_${i}():\n    return core_fn()\n`]),
  );
const REPO = {
  "core.py": "def core_fn():\n    return 1\n\n\nclass Base:\n    pass\n",
  ...callers(4),
  "leaf.py": "def lonely():\n    return 0\n",
};

describe("repo map", () => {
  it("ranks the most-referenced file first and an unreferenced one last", async () => {
    const index = await open(REPO);
    const order = rankFiles(index, []).map((f) => f.path);
    expect(order[0]).toBe("core.py");
    expect(order.at(-1)).toBe("leaf.py");
    expect(rankFiles(index, []).map((f) => f.path)).toEqual(order);
  });

  it("respects the budget at every size and grows with it", async () => {
    const index = await open(REPO);
    let previous = 0;
    for (const budget of [10, 30, 60, 120, 2000]) {
      const map = repoMap(index, budget);
      expect(map.tokens).toBeLessThanOrEqual(budget);
      expect(map.files).toBeGreaterThanOrEqual(previous);
      previous = map.files;
      expect(map.files + map.omitted).toBe(6);
    }
    const tiny = repoMap(index, 10);
    expect(tiny.omitted).toBeGreaterThan(0);
    expect(repoMap(index, 5000).omitted).toBe(0);
  });

  it("a focus file moves to the front and pulls its dependencies up", async () => {
    const index = await open({ ...REPO, "other.py": "def side():\n    return core_fn()\n" });
    const plain = repoMap(index, 5000)
      .text.split("\n")
      .filter((l) => !l.startsWith(" "));
    expect(plain[0]).toBe("core.py");
    const focused = repoMap(index, 5000, ["leaf.py"])
      .text.split("\n")
      .filter((l) => !l.startsWith(" "));
    expect(focused[0]).toBe("leaf.py");
    expect(
      rankFiles(index, index.pathMatches("user0.py"))
        .slice(0, 2)
        .map((f) => f.path),
    ).toEqual(["user0.py", "core.py"]);
  });

  it("prints definitions with line numbers and truncates long files", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `def fn_${i}():\n    pass\n`).join("\n");
    const index = await open({ "big.py": many });
    const map = repoMap(index, 2000);
    expect(map.text).toContain("big.py\n  1 function fn_0");
    expect(map.text).toContain("… +18 more");
  });

  it("shows classes and public functions first, hides nested helpers, and trims constants and private names last", async () => {
    const source = [
      "LIMIT = 10",
      "",
      "def _private():",
      "    pass",
      "",
      "def decorator(fn):",
      "    def wrapper(*a):",
      "        return fn(*a)",
      "    return wrapper",
      "",
      "class Service:",
      "    def run(self):",
      "        pass",
      "",
    ].join("\n");
    const index = await open({ "mod.py": source });
    const full = repoMap(index, 2000).text;
    expect(full).not.toContain("wrapper");
    expect(full).toContain("class Service");
    const defs = index.files.get("main\0mod.py")?.result.defs ?? [];
    const { shown, hidden } = significant(defs, 3);
    expect(shown.map((d) => d.name)).toEqual(["decorator", "Service", "run"]);
    expect(hidden).toBe(2);
  });

  it("a name defined in many files does not create edges", async () => {
    const files: Record<string, string> = {
      "caller.py": "def go():\n    return get()\n",
      "target.py": "def only_here():\n    return 1\n",
    };
    for (let i = 0; i < 12; i++) files[`m${i}.py`] = "def get():\n    return 1\n";
    const index = await open(files);
    const ranked = rankFiles(index, []).map((f) => f.path);
    expect(ranked.indexOf("m0.py")).toBeGreaterThan(-1);
    expect(new Set(rankFiles(index, []).map((f) => f.path)).size).toBe(14);
  });

  it("an empty index yields an empty map", async () => {
    const index = await open({ "notes.txt": "x" });
    expect(repoMap(index, 500)).toEqual({ text: "", tokens: 0, files: 0, omitted: 0 });
  });
});

const CHAIN = {
  "chain.py": [
    "def c():",
    "    return 1",
    "",
    "",
    "def b():",
    "    return c()",
    "",
    "",
    "def a():",
    "    return b()",
    "",
    "",
    "def x():",
    "    return a()",
    "",
    "",
    "def ping():",
    "    return pong()",
    "",
    "",
    "def pong():",
    "    return ping()",
    "",
    "",
    "def rec():",
    "    return rec()",
    "",
    "",
    "c()",
    "",
  ].join("\n"),
};

describe("impact", () => {
  it("follows callers of callers to the requested depth", async () => {
    const index = await open(CHAIN);
    const names = (depth: number) => impact(index, "c", depth).map((i) => `${i.depth}:${i.name}`);
    expect(names(1)).toEqual(["1:b", "1:(top level)"]);
    expect(names(2)).toEqual(["1:b", "1:(top level)", "2:a"]);
    expect(names(3)).toEqual(["1:b", "1:(top level)", "2:a", "3:x"]);
  });

  it("caps the depth at 3", async () => {
    const index = await open(CHAIN);
    expect(Math.max(...impact(index, "c", 9).map((i) => i.depth))).toBe(3);
  });

  it("ends on mutual recursion and ignores self recursion", async () => {
    const index = await open(CHAIN);
    const mutual = impact(index, "ping", 3);
    expect(mutual.map((i) => i.name)).toEqual(["pong", "ping"]);
    expect(impact(index, "rec", 3)).toEqual([]);
  });

  it("reports where each caller lives and what it calls", async () => {
    const index = await open(CHAIN);
    expect(impact(index, "b", 1)).toEqual([
      { depth: 1, name: "a", root: "main", path: "chain.py", line: 9, calls: "b" },
    ]);
    expect(impact(index, "never_called", 3)).toEqual([]);
  });
});
