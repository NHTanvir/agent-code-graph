# How do I add a language (Elixir, GDScript) with a tree-sitter grammar?

You need two files: the grammar compiled to `.wasm` and a `tags.scm` query that names definitions (`@definition.function`, `@definition.class`, ...) and references (`@reference.call`, ...), each with a `@name` capture.

1. Get a grammar `.wasm`. Many grammars attach one to their GitHub release; otherwise build it with `tree-sitter build --wasm`.
2. Take its `queries/tags.scm` (or write one) into your project.
3. Compute the hash: `sha256sum tree-sitter-elixir.wasm`.
4. Add an entry to `agent-code-graph.json`:

```json
{ "languages": [{ "name": "elixir", "ext": [".ex", ".exs"],
  "wasmUrl": "https://github.com/elixir-lang/tree-sitter-elixir/releases/download/v0.3.5/tree-sitter-elixir.wasm",
  "sha256": "1818ae0d7343f880abb0b7932c9a815f09896ca67b3e126096a2dd7677d1477b",
  "tagsQuery": "queries/elixir-tags.scm" }] }
```

5. Run `agent-code-graph grammars fetch elixir`, then `agent-code-graph index`.

`wasmUrl` can also be a local path. `tagsQuery` can be a list; later files are appended (TypeScript layers its query over the JavaScript one). A `@ignore` capture marks a range whose tags are dropped, as in tree-sitter-tags.

If the query does not fit the grammar, the error names the language. A grammar whose bytes do not match `sha256` exits with code 3 and is not cached.
