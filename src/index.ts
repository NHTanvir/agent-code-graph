import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { BlobCache } from "./cache.ts";
import { loadConfig } from "./config.ts";
import { Extractor } from "./extract.ts";
import { listFiles } from "./files.ts";
import { cacheDir, type GrammarOptions, loadGrammar } from "./grammars.ts";
import { languageFor, mergeLanguages, resolveQueryPaths } from "./languages.ts";
import { CliError, type Def, type FileResult, type LangEntry, type Ref, type Row } from "./types.ts";

export interface IndexOptions {
  offline?: boolean;
  fetchImpl?: typeof fetch;
}

export interface Root {
  label: string;
  dir: string;
}

export interface Indexed {
  root: string;
  path: string;
  lang: LangEntry;
  blob: string;
  fingerprint: string;
  result: FileResult;
}

export interface Stats {
  files: number;
  parsed: number;
  cached: number;
  reused: number;
  removed: number;
}

const FIND_LIMIT = 50;

export class CodeIndex {
  readonly files = new Map<string, Indexed>();
  private defs = new Map<string, { file: Indexed; def: Def }[]>();
  private refs = new Map<string, { file: Indexed; ref: Ref }[]>();
  private caches = new Map<string, BlobCache>();

  private constructor(
    readonly roots: Root[],
    private readonly languages: LangEntry[],
    private readonly userNames: Set<string>,
    private readonly exclude: string[],
    private readonly extractor: Extractor,
    private readonly configDir: string,
    private readonly grammarOptions: GrammarOptions,
  ) {}

  static async open(cwd: string, options: IndexOptions = {}): Promise<CodeIndex> {
    const dir = resolve(cwd);
    if (!existsSync(dir)) throw new CliError(`root ${dir} does not exist`, 2);
    const config = loadConfig(dir);
    const roots: Root[] = [{ label: "main", dir }];
    for (const path of config.paths) {
      const extra = resolve(dir, path);
      if (!existsSync(extra))
        throw new CliError(`agent-code-graph.json: path "${path}" does not exist (looked for ${extra})`, 2);
      let label = basename(extra) || "root";
      for (let n = 2; roots.some((r) => r.label === label); n++) label = `${basename(extra)}-${n}`;
      roots.push({ label, dir: extra });
    }
    const { languages, userNames } = mergeLanguages(config.languages);
    const grammar: GrammarOptions = {
      offline: options.offline ?? false,
      baseDir: dir,
      fetchImpl: options.fetchImpl,
    };
    const extractor = new Extractor(grammar, (entry) =>
      resolveQueryPaths(entry, !userNames.has(entry.name), dir),
    );
    return new CodeIndex(roots, languages, userNames, config.exclude, extractor, dir, grammar);
  }

  get parses(): number {
    return this.extractor.parses;
  }

  private cacheFor(root: Root, commonDir: string | null): BlobCache {
    let cache = this.caches.get(root.label);
    if (!cache) {
      const dir = commonDir
        ? join(commonDir, "agent-code-graph", "blobs")
        : join(cacheDir(), "nogit", createHash("sha1").update(realpathSync(root.dir)).digest("hex"));
      cache = new BlobCache(dir);
      this.caches.set(root.label, cache);
    }
    return cache;
  }

  /** Re-list files (cheap) and parse only what changed since the last call. */
  async refresh(): Promise<Stats> {
    const stats: Stats = { files: 0, parsed: 0, cached: 0, reused: 0, removed: 0 };
    const seen = new Set<string>();
    let changed = false;
    for (const root of this.roots) {
      const listing = await listFiles(
        root.dir,
        (path) => languageFor(path, this.languages) !== undefined,
        this.exclude,
      );
      const cache = this.cacheFor(root, listing.commonDir);
      for (const file of listing.files) {
        const key = `${root.label}\0${file.path}`;
        seen.add(key);
        const lang = languageFor(file.path, this.languages) as LangEntry;
        const fingerprint = await this.extractor.fingerprint(lang);
        const before = this.files.get(key);
        if (before && before.blob === file.blob && before.fingerprint === fingerprint) {
          stats.reused += 1;
          continue;
        }
        let result = await cache.get(file.blob, fingerprint);
        if (result) {
          stats.cached += 1;
        } else {
          const source = await readFile(join(root.dir, file.path), "utf8");
          result = await this.extractor.extract(lang, source);
          await cache.put(file.blob, fingerprint, result);
          stats.parsed += 1;
        }
        this.files.set(key, {
          root: root.label,
          path: file.path,
          lang,
          blob: file.blob,
          fingerprint,
          result,
        });
        changed = true;
      }
    }
    for (const key of [...this.files.keys()]) {
      if (!seen.has(key)) {
        this.files.delete(key);
        stats.removed += 1;
        changed = true;
      }
    }
    stats.files = this.files.size;
    if (changed || this.defs.size === 0) this.rebuild();
    return stats;
  }

  private rebuild(): void {
    this.defs = new Map();
    this.refs = new Map();
    for (const file of this.files.values()) {
      for (const def of file.result.defs) push(this.defs, def.name, { file, def });
      for (const ref of file.result.refs) push(this.refs, ref.name, { file, ref });
    }
  }

  definers(name: string): Indexed[] {
    return [...new Set((this.defs.get(name) ?? []).map((entry) => entry.file))];
  }

  referencedNames(file: Indexed): string[] {
    return [...new Set(file.result.refs.map((ref) => ref.name))];
  }

  /** Exact name first, then case-insensitive, then substring. */
  findSymbol(name: string, kind?: string): Row[] {
    const wanted = kind?.toLowerCase();
    const all = [...this.defs.entries()];
    let hits = all.filter(([key]) => key === name);
    if (hits.length === 0) hits = all.filter(([key]) => key.toLowerCase() === name.toLowerCase());
    if (hits.length === 0) hits = all.filter(([key]) => key.toLowerCase().includes(name.toLowerCase()));
    const rows = hits.flatMap(([, entries]) => entries).filter(({ def }) => !wanted || def.kind === wanted);
    return sortRows(rows.map(({ file, def }) => row(file, def.line, def.kind, def.name))).slice(
      0,
      FIND_LIMIT,
    );
  }

  findReferences(name: string): Row[] {
    return sortRows(
      (this.refs.get(name) ?? []).map(({ file, ref }) => row(file, ref.line, "reference", ref.name)),
    );
  }

  /** A path relative to a root, or absolute under one. */
  outline(path: string): Row[] {
    const wanted = this.relativePaths(path);
    const rows: Row[] = [];
    for (const file of this.files.values()) {
      if (wanted.some((w) => w.root === file.root && w.path === file.path)) {
        for (const def of file.result.defs) rows.push(row(file, def.line, def.kind, def.name));
      }
    }
    return rows.sort((a, b) => a.root.localeCompare(b.root) || a.line - b.line);
  }

  private relativePaths(path: string): { root: string; path: string }[] {
    const normal = path.split(sep).join("/").replace(/^\.\//, "");
    if (!isAbsolute(path)) return this.roots.map((r) => ({ root: r.label, path: normal }));
    return this.roots
      .map((r) => ({ root: r.label, path: relative(r.dir, path).split(sep).join("/") }))
      .filter((p) => !p.path.startsWith(".."));
  }

  pathMatches(path: string): Indexed[] {
    const wanted = this.relativePaths(path);
    return [...this.files.values()].filter((f) => wanted.some((w) => w.root === f.root && w.path === f.path));
  }

  /** Every reference to a name, with the innermost definition that contains it. */
  callersOf(name: string): { file: Indexed; line: number; within: Def | undefined }[] {
    return (this.refs.get(name) ?? []).map(({ file, ref }) => {
      let within: Def | undefined;
      for (const def of file.result.defs) {
        if (def.line <= ref.line && ref.line <= def.end && !(def.name === name && def.line === ref.line)) {
          if (!within || def.line >= within.line) within = def;
        }
      }
      return { file, line: ref.line, within };
    });
  }

  get multiRoot(): boolean {
    return this.roots.length > 1;
  }

  get userLanguageNames(): Set<string> {
    return this.userNames;
  }

  get languageEntries(): LangEntry[] {
    return this.languages;
  }

  /** Download (once) and verify a language's grammar into the cache. */
  async fetchGrammar(entry: LangEntry): Promise<void> {
    await loadGrammar(entry, this.grammarOptions);
  }

  get baseDir(): string {
    return this.configDir;
  }
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function row(file: Indexed, line: number, kind: string, name: string): Row {
  return { root: file.root, path: file.path, line, kind, name };
}

function sortRows(rows: Row[]): Row[] {
  return rows.sort((a, b) => a.root.localeCompare(b.root) || a.path.localeCompare(b.path) || a.line - b.line);
}
