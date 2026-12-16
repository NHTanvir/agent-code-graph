/** The one command table: the CLI parses from it and the README reference is generated from it. */
export interface Option {
  flag: string;
  arg?: string;
  description: string;
}

export interface Command {
  name: string;
  usage: string;
  summary: string;
  options: Option[];
}

export const GLOBAL_OPTIONS: Option[] = [
  { flag: "--root", arg: "DIR", description: "Project folder to index (default: current folder)" },
  { flag: "--offline", description: "Never download a grammar; use the cache or fail" },
  { flag: "--json", description: "Print JSON instead of text rows" },
  { flag: "--help", description: "Show help" },
];

export const COMMANDS: Command[] = [
  { name: "index", usage: "index", summary: "Build or refresh the index and print counts", options: [] },
  {
    name: "find",
    usage: "find <name>",
    summary: "Where a symbol is defined (exact, then case-insensitive, then substring)",
    options: [
      { flag: "--kind", arg: "KIND", description: "Only this kind, such as function, class or method" },
    ],
  },
  {
    name: "refs",
    usage: "refs <name>",
    summary: "Every place a name is referenced (name-based)",
    options: [],
  },
  { name: "outline", usage: "outline <path>", summary: "The symbols defined in one file", options: [] },
  {
    name: "map",
    usage: "map",
    summary: "A ranked repo map that fits a token budget",
    options: [
      {
        flag: "--budget",
        arg: "TOKENS",
        description: "Token budget, about 4 characters each (default 2000)",
      },
      { flag: "--focus", arg: "PATH", description: "Rank around this file; repeat for several" },
    ],
  },
  {
    name: "impact",
    usage: "impact <name>",
    summary: "Callers of callers by name, to a depth of at most 3",
    options: [{ flag: "--depth", arg: "N", description: "How many caller levels to follow (default 2)" }],
  },
  {
    name: "serve",
    usage: "serve --mcp",
    summary: "Run the MCP server on stdio",
    options: [{ flag: "--mcp", description: "Required: speak MCP over stdin and stdout" }],
  },
  {
    name: "install",
    usage: "install --agent <claude|codex|gemini>",
    summary: "Add the MCP entry to an agent's config; shows a diff first",
    options: [
      { flag: "--agent", arg: "NAME", description: "claude, codex or gemini" },
      { flag: "--yes", description: "Write the change (without it the diff is only printed)" },
    ],
  },
  {
    name: "grammars",
    usage: "grammars <list|fetch>",
    summary: "List the languages and their cache state, or download and verify their grammars",
    options: [],
  },
];

export const EXIT_CODES: { code: number; meaning: string }[] = [
  { code: 0, meaning: "success" },
  { code: 1, meaning: "no results" },
  { code: 2, meaning: "usage or configuration error" },
  { code: 3, meaning: "grammar download or sha256 verification failed" },
  { code: 70, meaning: "unexpected internal error (please report it)" },
];
