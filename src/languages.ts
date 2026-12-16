import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LangEntry } from "./types.ts";

/** The folder holding this package's package.json, found by walking up from this file. */
function findPackageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string };
      if (pkg.name === "agent-code-graph") return dir;
    } catch {
      // keep walking up
    }
    dir = dirname(dir);
  }
  throw new Error("agent-code-graph: cannot locate its own package folder (queries/ would be missing)");
}

export const PACKAGE_ROOT = findPackageRoot();

const release = (repo: string, tag: string, file: string): string =>
  `https://github.com/tree-sitter/${repo}/releases/download/${tag}/${file}`;

/** Built-in languages: grammar wasm from each grammar's GitHub release, pinned by sha256. */
export const BUILTIN_LANGUAGES: LangEntry[] = [
  {
    name: "python",
    ext: [".py", ".pyi"],
    wasmUrl: release("tree-sitter-python", "v0.25.0", "tree-sitter-python.wasm"),
    sha256: "16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47",
    tagsQuery: ["queries/python-tags.scm"],
  },
  {
    name: "javascript",
    ext: [".js", ".mjs", ".cjs", ".jsx"],
    wasmUrl: release("tree-sitter-javascript", "v0.25.0", "tree-sitter-javascript.wasm"),
    sha256: "5fb488d0cabb4775a594bab85682de5ad6ce83c0d6ac997a9f82dd084d571240",
    tagsQuery: ["queries/javascript-tags.scm"],
  },
  {
    name: "typescript",
    ext: [".ts", ".mts", ".cts"],
    wasmUrl: release("tree-sitter-typescript", "v0.23.2", "tree-sitter-typescript.wasm"),
    sha256: "778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d",
    tagsQuery: ["queries/javascript-tags.scm", "queries/typescript-tags.scm"],
  },
  {
    name: "tsx",
    ext: [".tsx"],
    wasmUrl: release("tree-sitter-typescript", "v0.23.2", "tree-sitter-tsx.wasm"),
    sha256: "79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8",
    tagsQuery: ["queries/javascript-tags.scm", "queries/typescript-tags.scm"],
  },
  {
    name: "go",
    ext: [".go"],
    wasmUrl: release("tree-sitter-go", "v0.25.0", "tree-sitter-go.wasm"),
    sha256: "9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7",
    tagsQuery: ["queries/go-tags.scm"],
  },
  {
    name: "rust",
    ext: [".rs"],
    wasmUrl: release("tree-sitter-rust", "v0.24.2", "tree-sitter-rust.wasm"),
    sha256: "24c89bd9252255e4aebbcbd7d2d308bd92c86dd95a130fdc80efa49577b8d738",
    tagsQuery: ["queries/rust-tags.scm"],
  },
  {
    name: "java",
    ext: [".java"],
    wasmUrl: release("tree-sitter-java", "v0.23.5", "tree-sitter-java.wasm"),
    sha256: "4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4",
    tagsQuery: ["queries/java-tags.scm"],
  },
  {
    name: "csharp",
    ext: [".cs"],
    wasmUrl: release("tree-sitter-c-sharp", "v0.24.0", "tree-sitter-c_sharp.wasm"),
    sha256: "e137386fcdfc2562a058f8048c76ab77b0663a318cb62d8026cd4d2e94944231",
    tagsQuery: ["queries/c-sharp-tags.scm", "queries/c-sharp-refs.scm"],
  },
  {
    name: "ruby",
    ext: [".rb"],
    wasmUrl: release("tree-sitter-ruby", "v0.23.1", "tree-sitter-ruby.wasm"),
    sha256: "09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4",
    tagsQuery: ["queries/ruby-tags.scm"],
  },
  {
    name: "php",
    ext: [".php"],
    wasmUrl: release("tree-sitter-php", "v0.25.2", "tree-sitter-php.wasm"),
    sha256: "481279390e8643a5072d86662c393961102ee97f69feaedf34082a3a88f223ec",
    tagsQuery: ["queries/php-tags.scm", "queries/php-refs.scm"],
  },
  {
    name: "c",
    ext: [".c", ".h"],
    wasmUrl: release("tree-sitter-c", "v0.24.2", "tree-sitter-c.wasm"),
    sha256: "83e8d7902b9d7f8c7c5cd4bd9acb5c7eb5faf42c09f85546b183964d3b5f48f9",
    tagsQuery: ["queries/c-tags.scm", "queries/c-refs.scm"],
  },
  {
    name: "cpp",
    ext: [".cc", ".cpp", ".cxx", ".hpp", ".hh", ".hxx"],
    wasmUrl: release("tree-sitter-cpp", "v0.23.4", "tree-sitter-cpp.wasm"),
    sha256: "174eb0deb75b2ec7881bcacda9f995648d8e683956e5c2267e69ab6dc503fcbf",
    tagsQuery: ["queries/cpp-tags.scm", "queries/cpp-refs.scm"],
  },
];

/** Built-in queries live in the package; user queries are relative to the config file's folder. */
export function resolveQueryPaths(entry: LangEntry, builtin: boolean, configDir: string): string[] {
  const list = Array.isArray(entry.tagsQuery) ? entry.tagsQuery : [entry.tagsQuery];
  return list.map((file) => join(builtin ? PACKAGE_ROOT : configDir, file));
}

/** Merge user entries over the built-ins: a user entry replaces a built-in of the same name, and wins any shared extension. */
export function mergeLanguages(user: LangEntry[]): { languages: LangEntry[]; userNames: Set<string> } {
  const userNames = new Set(user.map((entry) => entry.name));
  const claimed = new Set(user.flatMap((entry) => entry.ext.map((e) => e.toLowerCase())));
  const kept = BUILTIN_LANGUAGES.filter((entry) => !userNames.has(entry.name)).map((entry) => ({
    ...entry,
    ext: entry.ext.filter((e) => !claimed.has(e)),
  }));
  return { languages: [...kept.filter((entry) => entry.ext.length > 0), ...user], userNames };
}

/** The language for a file, by its longest matching extension. */
export function languageFor(path: string, languages: LangEntry[]): LangEntry | undefined {
  const lower = path.toLowerCase();
  let best: { entry: LangEntry; length: number } | undefined;
  for (const entry of languages) {
    for (const ext of entry.ext) {
      if (lower.endsWith(ext.toLowerCase()) && (!best || ext.length > best.length))
        best = { entry, length: ext.length };
    }
  }
  return best?.entry;
}
