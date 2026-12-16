# How do I give Claude Code a code graph without a background daemon?

Run `agent-code-graph install --agent claude --yes`. Claude Code starts `npx -y agent-code-graph serve --mcp` as a stdio child process when it needs it, and the process ends with the session. Nothing keeps running between sessions.

Freshness comes from a check on every tool call: the file list is re-read (`git ls-files -s`, `-m`, `-d`, `-o`) and only new or changed blobs are parsed. There is no file watcher, no usage statistics and no network access except the one-time, sha256-verified grammar download.
