# agent-code-graph vs CodeGraph

| | agent-code-graph | [CodeGraph](https://github.com/colbymchenry/codegraph) |
|---|---|---|
| Resolution | by name, like a repo map | resolved call graph, framework-aware routes |
| Languages | data: a wasm grammar and a query per language, add your own without a release | compiled into the kernel, one release per language |
| Index sharing | content-addressed by git blob sha, shared by every worktree | per project |
| Freshness | staleness check on each query, no process kept running | file watcher |
| Extra source roots | `paths` in `agent-code-graph.json` | single project |
| Telemetry, hosted tier | none | optional anonymous telemetry, hosted tier waitlist |
| Agent auto-config | Claude Code, Codex CLI, Gemini CLI | 20+ agents |
| Size | small TypeScript, one runtime dependency | large, with a Rust kernel |

Choose CodeGraph when you want the most complete resolved graph and one-step setup for many agents. Choose agent-code-graph when you want a small local tool that works for any tree-sitter language, across worktrees, with no daemon.
