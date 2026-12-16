# agent-code-graph: a local code knowledge graph MCP server for Claude Code, Codex and Gemini CLI

Give your coding agent `find_symbol`, `find_references`, `file_outline`, `impact` and a ranked `repo_map` over MCP, for any language you can point at a tree-sitter grammar. No daemon, no telemetry, no database.

```
npm i -g agent-code-graph
agent-code-graph install --agent claude     # prints a diff of .mcp.json first; add --yes to write it
agent-code-graph map --budget 2000          # ranked repo map; also find / refs / outline / impact
```

## How it works

1. `git ls-files -s` gives every tracked file's blob sha without reading the file. Modified and untracked files are hashed the way git hashes them.
2. Each file is parsed once with a tree-sitter grammar (WebAssembly, no native build) and a `tags.scm` query. The result is cached as JSON under `git rev-parse --git-common-dir`, **keyed by blob sha**, so every worktree and branch shares it. A branch switch re-parses only the blobs that changed.
3. Every query re-lists the files first (a cheap check, no watcher process) and parses only what is new.
4. References are matched **by name**, like a repo map, not by resolved type. See [why references are name-based](docs/faq/name-based-references.md).

## Languages are data

Ten language families ship built in (12 grammars): Python, JavaScript, TypeScript, TSX, Go, Rust, Java, C#, Ruby, PHP, C and C++. Each is an entry with a grammar `.wasm` pinned by sha256 plus a `tags.scm` query. Add your own in `agent-code-graph.json` without waiting for a release:

```json
{
  "paths": ["../shared-lib", "vendor/sdk"],
  "exclude": ["**/dist/**"],
  "languages": [{
    "name": "elixir",
    "ext": [".ex", ".exs"],
    "wasmUrl": "https://github.com/elixir-lang/tree-sitter-elixir/releases/download/v0.3.5/tree-sitter-elixir.wasm",
    "sha256": "1818ae0d7343f880abb0b7932c9a815f09896ca67b3e126096a2dd7677d1477b",
    "tagsQuery": "queries/elixir-tags.scm"
  }]
}
```

A grammar whose bytes do not match `sha256` is rejected and never cached. See [adding a language](docs/faq/add-a-language.md).

`paths` are extra roots indexed into the same graph; every result carries the `root` it came from.

## MCP tools

| Tool | Input |
|---|---|
| `find_symbol` | `name`, optional `kind` |
| `find_references` | `name` |
| `file_outline` | `path` |
| `repo_map` | optional `budget_tokens`, `focus_files` |
| `impact` | `name`, optional `depth` (1 to 3) |

Every row has `root`, `path`, `line`, `kind`, `name`. The CLI prints `src/cart.ts:42 function addItem`.

## CLI reference

<!-- cli-docs:start -->

| Command | What it does |
|---|---|
| `agent-code-graph index` | Build or refresh the index and print counts |
| `agent-code-graph find <name>` | Where a symbol is defined (exact, then case-insensitive, then substring) |
| `agent-code-graph refs <name>` | Every place a name is referenced (name-based) |
| `agent-code-graph outline <path>` | The symbols defined in one file |
| `agent-code-graph map` | A ranked repo map that fits a token budget |
| `agent-code-graph impact <name>` | Callers of callers by name, to a depth of at most 3 |
| `agent-code-graph serve --mcp` | Run the MCP server on stdio |
| `agent-code-graph install --agent <claude\|codex\|gemini>` | Add the MCP entry to an agent's config; shows a diff first |
| `agent-code-graph grammars <list\|fetch>` | List the languages and their cache state, or download and verify their grammars |

Options:

| Option | Applies to | Meaning |
|---|---|---|
| `--root <DIR>` | every command | Project folder to index (default: current folder) |
| `--offline` | every command | Never download a grammar; use the cache or fail |
| `--json` | every command | Print JSON instead of text rows |
| `--help` | every command | Show help |
| `--kind <KIND>` | `find` | Only this kind, such as function, class or method |
| `--budget <TOKENS>` | `map` | Token budget, about 4 characters each (default 2000) |
| `--focus <PATH>` | `map` | Rank around this file; repeat for several |
| `--depth <N>` | `impact` | How many caller levels to follow (default 2) |
| `--mcp` | `serve` | Required: speak MCP over stdin and stdout |
| `--agent <NAME>` | `install` | claude, codex or gemini |
| `--yes` | `install` | Write the change (without it the diff is only printed) |

Exit codes:

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | no results |
| 2 | usage or configuration error |
| 3 | grammar download or sha256 verification failed |
| 70 | unexpected internal error (please report it) |

<!-- cli-docs:end -->

## Install into an agent

`agent-code-graph install --agent claude|codex|gemini` shows a diff and writes only with `--yes`:

| Agent | File |
|---|---|
| Claude Code | `.mcp.json` in the project |
| Codex CLI | `~/.codex/config.toml` (or `$CODEX_HOME`) |
| Gemini CLI | `.gemini/settings.json` in the project |

Other agents: run `npx -y agent-code-graph serve --mcp` as a stdio MCP server.

## FAQ

- [How do I give Claude Code a code graph without a background daemon?](docs/faq/no-daemon.md)
- [How do I share a code index across git worktrees?](docs/faq/worktrees.md)
- [How do I add a language (Elixir, GDScript) with a tree-sitter grammar?](docs/faq/add-a-language.md)
- [What is a repo map and how is it ranked?](docs/faq/repo-map.md)
- [Why are references name-based and when are they wrong?](docs/faq/name-based-references.md)
- [agent-code-graph vs CodeGraph](docs/vs-codegraph.md)

## Not included

No type-resolved call graph, framework route detection, file watcher or daemon, embeddings, database, telemetry, hosted tier, UI, or auto-config beyond Claude Code, Codex CLI and Gemini CLI.

MIT licensed.
