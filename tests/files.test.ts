import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blobSha, listFiles } from "../src/files.ts";
import { globToRegExp } from "../src/glob.ts";
import { git, makeRepo, tmp, write } from "./helpers.ts";

const py = (path: string) => path.endsWith(".py");

describe("blob sha", () => {
  it("equals git hash-object for text, binary and empty content", () => {
    const dir = tmp();
    const cases: [string, Buffer][] = [
      ["text", Buffer.from("def f():\n    return 'é'\n")],
      ["binary", Buffer.from([0, 1, 2, 255, 254, 10, 13])],
      ["empty", Buffer.alloc(0)],
    ];
    for (const [name, content] of cases) {
      writeFileSync(join(dir, name), content);
      const expected = execFileSync("git", ["hash-object", "--no-filters", join(dir, name)], {
        encoding: "utf8",
      }).trim();
      expect(blobSha(content)).toBe(expected);
    }
  });
});

describe("listFiles in a git repository", () => {
  it("lists tracked, modified and untracked files; skips ignored, deleted and non-source files", async () => {
    const root = makeRepo({
      "a.py": "x = 1\n",
      "b.py": "y = 2\n",
      "gone.py": "z = 3\n",
      "notes.txt": "n\n",
      ".gitignore": "ignored.py\n",
    });
    write(root, { "a.py": "x = 100\n", "new.py": "n = 1\n", "ignored.py": "i = 1\n" });
    rmSync(join(root, "gone.py"));
    const listing = await listFiles(root, py, []);
    expect(listing.files.map((f) => f.path)).toEqual(["a.py", "b.py", "new.py"]);
    for (const file of listing.files) {
      expect(file.blob).toBe(
        execFileSync("git", ["hash-object", join(root, file.path)], { encoding: "utf8" }).trim(),
      );
    }
    expect(listing.commonDir).toBe(join(root, ".git"));
  });

  it("takes unchanged files' blob shas from the index, so they match git ls-files", async () => {
    const root = makeRepo({ "a.py": "x = 1\n", "sub/b.py": "y = 2\n" });
    const listing = await listFiles(root, py, []);
    const staged = git(root, "ls-files", "-s")
      .split("\n")
      .map((l) => l.split(/\s+/)[1]);
    expect(listing.files.map((f) => f.blob)).toEqual(staged);
  });

  it("applies exclude globs and the size cap", async () => {
    const root = makeRepo({ "src/a.py": "x = 1\n", "dist/b.py": "y = 2\n", "src/gen/c.py": "z = 3\n" });
    write(root, { "src/huge.py": `# ${"x".repeat(1024 * 1024)}\n` });
    const listing = await listFiles(root, py, ["dist/**", "**/gen/**"]);
    expect(listing.files.map((f) => f.path)).toEqual(["src/a.py"]);
  });

  it("paths with spaces and unicode survive", async () => {
    const root = makeRepo({ "my dir/ü file.py": "x = 1\n" });
    expect((await listFiles(root, py, [])).files.map((f) => f.path)).toEqual(["my dir/ü file.py"]);
  });
});

describe("listFiles outside git", () => {
  it("walks the folder, skips node_modules and .git, and reports no common dir", async () => {
    const root = tmp();
    write(root, {
      "a.py": "x = 1\n",
      "node_modules/pkg/b.py": "y = 2\n",
      ".git/hooks/c.py": "z = 3\n",
      "d/e.py": "w = 4\n",
    });
    mkdirSync(join(root, "empty"));
    const listing = await listFiles(root, py, []);
    expect(listing.files.map((f) => f.path)).toEqual(["a.py", "d/e.py"]);
    expect(listing.commonDir).toBeNull();
  });
});

describe("glob", () => {
  it("handles **, *, ? and escapes regex characters", () => {
    expect(globToRegExp("**/dist/**").test("a/b/dist/x.js")).toBe(true);
    expect(globToRegExp("**/dist/**").test("dist/x.js")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/sub/a.ts")).toBe(false);
    expect(globToRegExp("a?.py").test("ab.py")).toBe(true);
    expect(globToRegExp("a.py").test("aXpy")).toBe(false);
    expect(globToRegExp("(x)+.py").test("(x)+.py")).toBe(true);
  });
});
