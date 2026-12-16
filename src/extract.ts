import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Language, Parser, Query } from "web-tree-sitter";
import { type GrammarOptions, loadGrammar } from "./grammars.ts";
import { CliError, type Def, type FileResult, type LangEntry, type Ref } from "./types.ts";

interface Loaded {
  parser: Parser;
  query: Query;
  language: Language;
}

let ready: Promise<void> | undefined;

/** Parses files with tree-sitter wasm grammars and turns tags.scm matches into definitions and references. */
export class Extractor {
  private readonly loaded = new Map<string, Promise<Loaded>>();
  private readonly queries = new Map<string, string>();
  parses = 0;

  constructor(
    private readonly grammar: GrammarOptions,
    private readonly queryFiles: (entry: LangEntry) => string[],
  ) {}

  private async queryText(entry: LangEntry): Promise<string> {
    const known = this.queries.get(entry.name);
    if (known !== undefined) return known;
    const parts: string[] = [];
    for (const file of this.queryFiles(entry)) {
      try {
        parts.push(await readFile(file, "utf8"));
      } catch (error) {
        throw new CliError(
          `language "${entry.name}": cannot read tags query ${file}: ${(error as Error).message}`,
          2,
        );
      }
    }
    const text = parts.join("\n");
    this.queries.set(entry.name, text);
    return text;
  }

  /** Changes whenever the grammar or the query does, so cached results never go stale. */
  async fingerprint(entry: LangEntry): Promise<string> {
    const text = await this.queryText(entry);
    return createHash("sha256").update(entry.sha256).update("\0").update(text).digest("hex").slice(0, 12);
  }

  private load(entry: LangEntry): Promise<Loaded> {
    let promise = this.loaded.get(entry.name);
    if (!promise) {
      promise = (async () => {
        ready ??= Parser.init();
        await ready;
        const { Language } = await import("web-tree-sitter");
        const language = await Language.load(await loadGrammar(entry, this.grammar));
        const parser = new Parser();
        parser.setLanguage(language);
        let query: Query;
        try {
          query = new Query(language, await this.queryText(entry));
        } catch (error) {
          if (error instanceof CliError) throw error;
          throw new CliError(
            `language "${entry.name}": its tags query does not fit its grammar: ${(error as Error).message}`,
            2,
          );
        }
        return { parser, query, language };
      })();
      this.loaded.set(entry.name, promise);
    }
    return promise;
  }

  async extract(entry: LangEntry, source: string): Promise<FileResult> {
    const { parser, query } = await this.load(entry);
    this.parses += 1;
    const tree = parser.parse(source);
    if (!tree) return { defs: [], refs: [] };
    try {
      const ignored: [number, number][] = [];
      const found: {
        kind: "def" | "ref";
        tag: string;
        name: string;
        at: [number, number];
        line: number;
        end: number;
      }[] = [];
      for (const match of query.matches(tree.rootNode)) {
        let name: (typeof match.captures)[number] | undefined;
        let tag: (typeof match.captures)[number] | undefined;
        for (const capture of match.captures) {
          if (capture.name === "ignore") ignored.push([capture.node.startIndex, capture.node.endIndex]);
          else if (capture.name === "name") name ??= capture;
          else if (capture.name.startsWith("definition.") || capture.name.startsWith("reference."))
            tag ??= capture;
        }
        if (!name || !tag) continue;
        const isDef = tag.name.startsWith("definition.");
        found.push({
          kind: isDef ? "def" : "ref",
          tag: tag.name.slice(tag.name.indexOf(".") + 1),
          name: name.node.text,
          at: [name.node.startIndex, name.node.endIndex],
          line: name.node.startPosition.row + 1,
          end: tag.node.endPosition.row + 1,
        });
      }
      const defs = new Map<string, Def>();
      const refs = new Map<string, Ref>();
      for (const item of found) {
        if (ignored.some(([from, to]) => item.at[0] >= from && item.at[1] <= to)) continue;
        if (item.kind === "def") {
          const key = `${item.name}\0${item.line}`;
          const same = defs.get(key);
          if (!same || (item.tag === "method" && same.kind === "function"))
            defs.set(key, { name: item.name, kind: item.tag, line: item.line, end: item.end });
        } else refs.set(`${item.name}\0${item.line}`, { name: item.name, line: item.line });
      }
      const byLine = (a: { line: number; name: string }, b: { line: number; name: string }) =>
        a.line - b.line || a.name.localeCompare(b.name);
      return { defs: [...defs.values()].sort(byLine), refs: [...refs.values()].sort(byLine) };
    } finally {
      tree.delete();
    }
  }
}
