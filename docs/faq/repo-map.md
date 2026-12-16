# What is a repo map and how is it ranked?

A repo map is a short outline of the files in a project that matter most, so an agent can orient itself without reading everything.

Files are ranked with PageRank. A file points at the files that define names it references; when a name is defined in several files the weight is split between them, and names defined in more than 10 files are ignored as too generic. A weaker back edge lets dependents show up too. With `--focus <path>` the walk restarts from that file (70% of the restart weight), so its dependencies and dependents rise.

The output is trimmed to `--budget` tokens, estimated as characters divided by 4. Each file lists up to 12 definitions with line numbers, then fewer, then the file is dropped, so the map always fits.
