import type { CodeIndex } from "./index.ts";

export interface Impact {
  depth: number;
  name: string;
  root: string;
  path: string;
  line: number;
  calls: string;
}

export const MAX_DEPTH = 3;

/** Callers of callers by name, breadth first, never visiting a name twice so cycles end. */
export function impact(index: CodeIndex, name: string, depth = 2): Impact[] {
  const limit = Math.min(Math.max(1, depth), MAX_DEPTH);
  const visited = new Set([name]);
  const results: Impact[] = [];
  let frontier = [name];
  for (let level = 1; level <= limit; level++) {
    const next: string[] = [];
    for (const target of frontier) {
      for (const caller of index.callersOf(target)) {
        const owner = caller.within;
        if (owner?.name === target) continue;
        const label = owner?.name ?? "(top level)";
        const line = owner?.line ?? caller.line;
        results.push({
          depth: level,
          name: label,
          root: caller.file.root,
          path: caller.file.path,
          line,
          calls: target,
        });
        if (owner && !visited.has(owner.name)) {
          visited.add(owner.name);
          next.push(owner.name);
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  const seen = new Set<string>();
  return results.filter((r) => {
    const key = `${r.depth}\0${r.root}\0${r.path}\0${r.line}\0${r.name}\0${r.calls}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
