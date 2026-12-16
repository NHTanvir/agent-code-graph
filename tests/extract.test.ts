import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Extractor } from "../src/extract.ts";
import { BUILTIN_LANGUAGES, languageFor, mergeLanguages, resolveQueryPaths } from "../src/languages.ts";

const extractor = new Extractor({ offline: true, baseDir: "." }, (entry) =>
  resolveQueryPaths(entry, true, "."),
);

async function extract(file: string) {
  const lang = languageFor(file, BUILTIN_LANGUAGES);
  if (!lang) throw new Error(`no language for ${file}`);
  const result = await extractor.extract(lang, readFileSync(join("tests/fixtures/langs", file), "utf8"));
  return {
    defs: result.defs.map((d) => `${d.kind}:${d.name}@${d.line}-${d.end}`),
    refs: result.refs.map((r) => `${r.name}@${r.line}`),
  };
}

// One fixture per built-in language: definitions with their line ranges, and the call to `helper`.
const EXPECTED: Record<string, { defs: string[]; callsHelper: string }> = {
  "sample.py": {
    defs: ["class:Cart@1-3", "function:add_item@2-3", "function:helper@6-7"],
    callsHelper: "helper@3",
  },
  "sample.js": {
    defs: ["class:Cart@1-5", "method:addItem@2-4", "function:helper@7-9"],
    callsHelper: "helper@3",
  },
  "sample.ts": {
    defs: ["interface:Item@1-3", "class:Cart@5-9", "method:addItem@6-8", "function:helper@11-13"],
    callsHelper: "helper@7",
  },
  "sample.tsx": { defs: ["function:View@1-3", "function:render@5-7"], callsHelper: "render@2" },
  "sample.go": {
    defs: ["type:Cart@3-3", "method:AddItem@5-7", "function:helper@9-11"],
    callsHelper: "helper@6",
  },
  "sample.rs": {
    defs: ["class:Cart@1-1", "method:add_item@4-6", "function:helper@9-11"],
    callsHelper: "helper@5",
  },
  "Sample.java": {
    defs: ["class:Sample@1-9", "method:addItem@2-4", "method:helper@6-8"],
    callsHelper: "helper@3",
  },
  "sample.cs": {
    defs: ["class:Cart@1-12", "method:AddItem@3-6", "method:Helper@8-11"],
    callsHelper: "Helper@5",
  },
  "sample.rb": {
    defs: ["class:Cart@1-9", "method:add_item@2-4", "method:helper@6-8"],
    callsHelper: "helper@3",
  },
  "sample.php": {
    defs: ["class:Cart@2-6", "function:addItem@3-5", "function:helper@8-10"],
    callsHelper: "helper@4",
  },
  "sample.c": { defs: ["function:helper@1-1", "function:add_item@5-5"], callsHelper: "helper@6" },
  "sample.cpp": {
    defs: ["class:Cart@1-4", "function:addItem@3-3", "function:helper@6-6"],
    callsHelper: "helper@3",
  },
};

describe("tags extract defs and refs per built-in language", () => {
  for (const [file, expected] of Object.entries(EXPECTED)) {
    it(`${file}`, async () => {
      const found = await extract(file);
      expect(found.defs).toEqual(expected.defs);
      expect(found.refs).toContain(expected.callsHelper);
    });
  }

  it("covers all 12 built-in language entries", () => {
    expect(BUILTIN_LANGUAGES).toHaveLength(12);
    const covered = new Set(Object.keys(EXPECTED).map((f) => languageFor(f, BUILTIN_LANGUAGES)?.name));
    expect(covered).toEqual(new Set(BUILTIN_LANGUAGES.map((l) => l.name)));
  });

  it("does not report a method twice as method and function", async () => {
    const found = await extract("sample.rs");
    expect(found.defs.filter((d) => d.includes("add_item"))).toEqual(["method:add_item@4-6"]);
  });

  it("returns an empty result for an empty file", async () => {
    const lang = languageFor("x.py", BUILTIN_LANGUAGES);
    expect(await extractor.extract(lang as NonNullable<typeof lang>, "")).toEqual({ defs: [], refs: [] });
  });

  it("tolerates syntax errors and still finds what parses", async () => {
    const lang = languageFor("x.py", BUILTIN_LANGUAGES) as NonNullable<ReturnType<typeof languageFor>>;
    const result = await extractor.extract(lang, "def ok():\n    pass\n\ndef broken(:\n    pass\n");
    expect(result.defs.map((d) => d.name)).toContain("ok");
  });

  it("fingerprint changes with the query text and is stable otherwise", async () => {
    const lang = languageFor("x.py", BUILTIN_LANGUAGES) as NonNullable<ReturnType<typeof languageFor>>;
    const same = new Extractor({ offline: true, baseDir: "." }, (e) => resolveQueryPaths(e, true, "."));
    expect(await same.fingerprint(lang)).toBe(await extractor.fingerprint(lang));
    const other = new Extractor({ offline: true, baseDir: "." }, () => ["tests/fixtures/langs/sample.py"]);
    expect(await other.fingerprint(lang)).not.toBe(await extractor.fingerprint(lang));
  });

  it("a user entry replaces a built-in of the same name and wins a shared extension", () => {
    const user = { name: "mypy", ext: [".py"], wasmUrl: "x", sha256: "0".repeat(64), tagsQuery: ["q.scm"] };
    const { languages } = mergeLanguages([user]);
    expect(languageFor("a.py", languages)?.name).toBe("mypy");
    expect(languageFor("a.pyi", languages)?.name).toBe("python");
    const { languages: replaced } = mergeLanguages([{ ...user, name: "python", ext: [".py", ".pyi"] }]);
    expect(replaced.filter((l) => l.name === "python")).toHaveLength(1);
    expect(languageFor("Makefile", languages)).toBeUndefined();
  });
});
