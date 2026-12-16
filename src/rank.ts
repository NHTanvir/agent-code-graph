import type { CodeIndex, Indexed } from "./index.ts";
import type { Def } from "./types.ts";

const MAX_DEFINERS = 10;
const DAMPING = 0.85;
const DEFS_PER_FILE = 12;

export interface RepoMap {
  text: string;
  tokens: number;
  files: number;
  omitted: number;
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

/**
 * PageRank over file edges. File A points at the files that define names A references (split across
 * the definers of a name); a weaker back edge lets dependents of a focus file surface too.
 */
export function rankFiles(index: CodeIndex, focus: Indexed[]): Indexed[] {
  const files = [...index.files.values()];
  const position = new Map(files.map((file, i) => [file, i]));
  const n = files.length;
  if (n === 0) return [];
  const out: Map<number, number>[] = files.map(() => new Map());
  for (const [i, file] of files.entries()) {
    const own = new Set(file.result.defs.map((def) => def.name));
    for (const name of index.referencedNames(file)) {
      if (own.has(name)) continue;
      const definers = index.definers(name);
      if (definers.length === 0 || definers.length > MAX_DEFINERS) continue;
      for (const definer of definers) {
        const j = position.get(definer) as number;
        const weight = 1 / definers.length;
        out[i]?.set(j, (out[i]?.get(j) ?? 0) + weight);
        out[j]?.set(i, (out[j]?.get(i) ?? 0) + weight * 0.3);
      }
    }
  }
  const focusIdx = new Set(focus.map((file) => position.get(file) as number));
  const personal = files.map((_, i) =>
    focusIdx.size === 0 ? 1 / n : (focusIdx.has(i) ? 0.7 / focusIdx.size : 0) + 0.3 / n,
  );
  let rank = personal.slice();
  for (let step = 0; step < 60; step++) {
    const next = personal.map((p) => (1 - DAMPING) * p);
    for (let i = 0; i < n; i++) {
      const edges = out[i] as Map<number, number>;
      const total = [...edges.values()].reduce((a, b) => a + b, 0);
      const share = DAMPING * (rank[i] as number);
      if (total === 0) {
        for (let j = 0; j < n; j++) next[j] = (next[j] as number) + share * (personal[j] as number);
      } else {
        for (const [j, w] of edges) next[j] = (next[j] as number) + (share * w) / total;
      }
    }
    const delta = next.reduce((sum, value, i) => sum + Math.abs(value - (rank[i] as number)), 0);
    rank = next;
    if (delta < 1e-9) break;
  }
  const score = new Map(files.map((file, i) => [file, rank[i] as number]));
  return files.sort((a, b) => {
    const focusDiff = Number(focus.includes(b)) - Number(focus.includes(a));
    return focusDiff || (score.get(b) as number) - (score.get(a) as number) || a.path.localeCompare(b.path);
  });
}

const CONTAINERS = new Set(["class", "interface", "type", "module", "enum", "struct", "trait"]);
const CALLABLES = new Set(["function", "method"]);

/** Lower is shown first: containers, then public callables, then private ones, then everything else. */
function priority(def: Def): number {
  if (CONTAINERS.has(def.kind)) return 0;
  if (CALLABLES.has(def.kind)) return def.name.startsWith("_") ? 2 : 1;
  return 3;
}

/** Definitions worth showing: nothing nested inside a function body, most important first when trimmed. */
export function significant(defs: Def[], limit: number): { shown: Def[]; hidden: number } {
  const top = defs.filter(
    (d) => !defs.some((o) => o !== d && CALLABLES.has(o.kind) && o.line < d.line && d.end <= o.end),
  );
  const chosen = [...top].sort((a, b) => priority(a) - priority(b) || a.line - b.line).slice(0, limit);
  return { shown: chosen.sort((a, b) => a.line - b.line), hidden: top.length - chosen.length };
}

function block(file: Indexed, multi: boolean, limit: number): string {
  const { shown, hidden } = significant(file.result.defs, limit);
  const lines = [`${multi ? `${file.root}:` : ""}${file.path}`];
  for (const def of shown) lines.push(`  ${def.line} ${def.kind} ${def.name}`);
  if (hidden > 0) lines.push(`  … +${hidden} more`);
  return `${lines.join("\n")}\n`;
}

/** A ranked outline of the repository that fits a token budget (about 4 characters per token). */
export function repoMap(index: CodeIndex, budgetTokens: number, focusPaths: string[] = []): RepoMap {
  const focus = focusPaths.flatMap((path) => index.pathMatches(path));
  const ranked = rankFiles(index, focus).filter((file) => file.result.defs.length > 0);
  const budget = Math.max(0, budgetTokens) * 4;
  let text = "";
  let shown = 0;
  for (const file of ranked) {
    let chunk = "";
    for (const limit of [DEFS_PER_FILE, 6, 3]) {
      chunk = block(file, index.multiRoot, limit);
      if (text.length + chunk.length <= budget) break;
      chunk = "";
    }
    if (chunk === "") break;
    text += chunk;
    shown += 1;
  }
  return { text, tokens: estimateTokens(text), files: shown, omitted: ranked.length - shown };
}
