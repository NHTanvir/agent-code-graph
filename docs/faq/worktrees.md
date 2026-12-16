# How do I share a code index across git worktrees?

You do not have to do anything. Parse results are stored in `<git-common-dir>/agent-code-graph/blobs/`, which every worktree of a repository shares, under a key made of the file's git blob sha and a fingerprint of the grammar and query.

A new worktree (`git worktree add`) therefore parses nothing for files whose content already exists in another worktree. Switching branches parses only the files whose content differs. Outside git, results are cached under the user cache folder, keyed by the folder.
