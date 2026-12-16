import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BlobCache } from "../src/cache.ts";
import { CodeIndex } from "../src/index.ts";
import { git, makeRepo, PY, tmp } from "./helpers.ts";

const result = { defs: [{ name: "f", kind: "function", line: 1, end: 2 }], refs: [] };

describe("blob cache", () => {
  it("round-trips, misses cleanly, and leaves no temp files", async () => {
    const dir = tmp();
    const cache = new BlobCache(dir);
    expect(await cache.get("ab".repeat(20), "fp")).toBeNull();
    await cache.put("ab".repeat(20), "fp", result);
    expect(await cache.get("ab".repeat(20), "fp")).toEqual(result);
    expect(await cache.get("ab".repeat(20), "other")).toBeNull();
    expect(readdirSync(join(dir, "ab")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("treats a corrupt entry as a miss and removes it", async () => {
    const dir = tmp();
    const cache = new BlobCache(dir);
    await cache.put("cd".repeat(20), "fp", result);
    const file = join(dir, "cd", `${"cd".repeat(20)}-fp.json`);
    writeFileSync(file, "{not json");
    expect(await cache.get("cd".repeat(20), "fp")).toBeNull();
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, '{"defs": 1}');
    expect(await cache.get("cd".repeat(20), "fp")).toBeNull();
  });

  it("concurrent writers of the same entry never leave a torn file", async () => {
    const dir = tmp();
    const cache = new BlobCache(dir);
    await Promise.all(Array.from({ length: 20 }, () => cache.put("ef".repeat(20), "fp", result)));
    expect(await cache.get("ef".repeat(20), "fp")).toEqual(result);
  });
});

describe("shared across worktrees and branches", () => {
  it("the second worktree performs zero parses", async () => {
    const repo = makeRepo(PY);
    const first = await CodeIndex.open(repo, { offline: true });
    const a = await first.refresh();
    expect(a).toMatchObject({ files: 2, parsed: 2, cached: 0 });

    const worktree = join(tmp(), "wt");
    git(repo, "worktree", "add", "-q", "-b", "feature", worktree);
    const second = await CodeIndex.open(worktree, { offline: true });
    const b = await second.refresh();
    expect(b).toMatchObject({ files: 2, parsed: 0, cached: 2 });
    expect(second.parses).toBe(0);
    expect(second.findSymbol("helper")).toHaveLength(1);
    expect(existsSync(join(repo, ".git", "agent-code-graph", "blobs"))).toBe(true);
  });

  it("a branch switch re-parses only the changed blobs", async () => {
    const repo = makeRepo(PY);
    const index = await CodeIndex.open(repo, { offline: true });
    await index.refresh();
    git(repo, "checkout", "-q", "-b", "edit");
    writeFileSync(
      join(repo, "util.py"),
      "def helper(item):\n    return item\n\n\ndef added():\n    return 2\n",
    );
    git(repo, "commit", "-qam", "edit util");
    const onEdit = await index.refresh();
    expect(onEdit).toMatchObject({ parsed: 1, reused: 1 });
    expect(index.findSymbol("added")).toHaveLength(1);
    git(repo, "checkout", "-q", "main");
    const back = await index.refresh();
    expect(back).toMatchObject({ parsed: 0, cached: 1, reused: 1 });
    expect(index.findSymbol("added")).toHaveLength(0);
  });

  it("identical content in two files shares one cache entry", async () => {
    const repo = makeRepo({ "a.py": "def same():\n    pass\n", "b.py": "def same():\n    pass\n" });
    const index = await CodeIndex.open(repo, { offline: true });
    const stats = await index.refresh();
    expect(stats.parsed + stats.cached).toBe(2);
    expect(stats.parsed).toBe(1);
    expect(index.findSymbol("same")).toHaveLength(2);
  });

  it("works outside git with a cache under the cache folder", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.py"), "def f():\n    pass\n");
    const index = await CodeIndex.open(dir, { offline: true });
    expect(await index.refresh()).toMatchObject({ files: 1, parsed: 1 });
    const again = await CodeIndex.open(dir, { offline: true });
    expect(await again.refresh()).toMatchObject({ files: 1, parsed: 0, cached: 1 });
  });
});
