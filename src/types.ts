export interface Def {
  name: string;
  kind: string;
  line: number;
  end: number;
}

export interface Ref {
  name: string;
  line: number;
}

export interface FileResult {
  defs: Def[];
  refs: Ref[];
}

/** A language is data: a grammar wasm (sha256-pinned) plus one or more tags queries. */
export interface LangEntry {
  name: string;
  ext: string[];
  wasmUrl: string;
  sha256: string;
  tagsQuery: string | string[];
}

export interface Row {
  root: string;
  path: string;
  line: number;
  kind: string;
  name: string;
}

export interface UserConfig {
  paths: string[];
  exclude: string[];
  languages: LangEntry[];
}

/** Error with the process exit code it maps to: 1 no results, 2 usage, 3 grammar fetch or verify. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly code: 1 | 2 | 3,
  ) {
    super(message);
    this.name = "CliError";
  }
}

export function formatRow(row: Row, withRoot: boolean): string {
  return `${withRoot ? `${row.root}:` : ""}${row.path}:${row.line} ${row.kind} ${row.name}`;
}
