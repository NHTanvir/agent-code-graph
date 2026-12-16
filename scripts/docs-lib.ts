import { COMMANDS, EXIT_CODES, GLOBAL_OPTIONS, type Option } from "../src/commands.ts";

export const START = "<!-- cli-docs:start -->";
export const END = "<!-- cli-docs:end -->";

const cell = (text: string): string => text.replace(/\|/g, "\\|");

const flag = (o: Option): string => `\`${o.flag}${o.arg ? ` <${o.arg}>` : ""}\``;

export function render(): string {
  const lines = [START, "", "| Command | What it does |", "|---|---|"];
  for (const c of COMMANDS) lines.push(`| \`agent-code-graph ${cell(c.usage)}\` | ${c.summary} |`);
  lines.push("", "Options:", "", "| Option | Applies to | Meaning |", "|---|---|---|");
  for (const o of GLOBAL_OPTIONS) lines.push(`| ${flag(o)} | every command | ${o.description} |`);
  for (const c of COMMANDS)
    for (const o of c.options) lines.push(`| ${flag(o)} | \`${c.name}\` | ${o.description} |`);
  lines.push("", "Exit codes:", "", "| Code | Meaning |", "|---|---|");
  for (const e of EXIT_CODES) lines.push(`| ${e.code} | ${e.meaning} |`);
  lines.push("", END);
  return lines.join("\n");
}

/** Command names that docs mention inside code (`agent-code-graph <word>`) but the table lacks. */
export function unknownCommands(markdown: string): string[] {
  const known = new Set(COMMANDS.map((c) => c.name));
  const spans = [...markdown.matchAll(/```[\s\S]*?```|`[^`\n]+`/g)].map((m) => m[0]);
  const bad = new Set<string>();
  for (const span of spans) {
    for (const hit of span.matchAll(/(?:^|[\s`$])agent-code-graph[ \t]+([a-z][a-z-]*)/g)) {
      const word = hit[1] as string;
      if (!known.has(word)) bad.add(word);
    }
  }
  return [...bad];
}
