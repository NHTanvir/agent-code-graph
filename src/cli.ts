import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import { COMMANDS, EXIT_CODES, GLOBAL_OPTIONS } from "./commands.ts";
import { grammarPath } from "./grammars.ts";
import { impact } from "./impact.ts";
import { CodeIndex } from "./index.ts";
import { AGENTS, type Agent, applyInstall, diff, planInstall } from "./install.ts";
import { serveMcp } from "./mcp.ts";
import { repoMap } from "./rank.ts";
import { CliError, formatRow, type Row } from "./types.ts";
import { VERSION } from "./version.ts";

export interface Io {
  out(text: string): void;
  err(text: string): void;
  cwd: string;
  stdin: Readable;
  stdout: Writable;
}

const FLAGS = {
  root: { type: "string" },
  offline: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  kind: { type: "string" },
  depth: { type: "string" },
  budget: { type: "string" },
  focus: { type: "string", multiple: true },
  agent: { type: "string" },
  yes: { type: "boolean" },
  mcp: { type: "boolean" },
} as const;

export function helpText(): string {
  const lines = [
    `agent-code-graph ${VERSION}: a local code symbol graph and MCP server for AI coding agents`,
    "",
    "Usage: agent-code-graph <command> [options]",
    "",
    "Commands:",
  ];
  for (const command of COMMANDS) lines.push(`  ${command.usage.padEnd(40)} ${command.summary}`);
  lines.push("", "Options for every command:");
  for (const option of GLOBAL_OPTIONS)
    lines.push(
      `  ${(option.flag + (option.arg ? ` <${option.arg}>` : "")).padEnd(24)} ${option.description}`,
    );
  lines.push("", "Exit codes:");
  for (const exit of EXIT_CODES) lines.push(`  ${exit.code}  ${exit.meaning}`);
  return lines.join("\n");
}

function integer(
  value: string | undefined,
  flag: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max)
    throw new CliError(`${flag} must be a whole number from ${min} to ${max}`, 2);
  return n;
}

function printRows(io: Io, index: CodeIndex, rows: Row[], json: boolean): number {
  if (json) io.out(JSON.stringify({ results: rows }));
  else for (const row of rows) io.out(formatRow(row, index.multiRoot));
  return rows.length === 0 ? 1 : 0;
}

export async function main(argv: string[], io: Io): Promise<number> {
  try {
    return await run(argv, io);
  } catch (error) {
    if (error instanceof CliError) {
      io.err(`error: ${error.message}`);
      return error.code;
    }
    io.err(`internal error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return 70;
  }
}

async function run(argv: string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof FLAGS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: argv, options: FLAGS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new CliError(`${(error as Error).message}. Run agent-code-graph --help`, 2);
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.out(VERSION);
    return 0;
  }
  const [name, ...rest] = positionals;
  if (values.help) {
    io.out(helpText());
    return 0;
  }
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) {
    throw new CliError(
      name
        ? `unknown command "${name}". Run agent-code-graph --help`
        : "no command given. Run agent-code-graph --help",
      2,
    );
  }
  const allowed = new Set([...GLOBAL_OPTIONS, ...command.options].map((o) => o.flag.slice(2)));
  for (const key of Object.keys(values)) {
    if (!allowed.has(key) && key !== "version")
      throw new CliError(`--${key} does not apply to "${command.name}"`, 2);
  }
  const json = values.json ?? false;
  const root = resolve(io.cwd, values.root ?? ".");
  const need = (what: string): string => {
    const value = rest[0];
    if (!value || rest.length > 1)
      throw new CliError(`usage: agent-code-graph ${command.usage} (needs exactly one ${what})`, 2);
    return value;
  };

  if (command.name === "install") {
    const agent = values.agent as Agent | undefined;
    if (!agent || !AGENTS.includes(agent)) throw new CliError(`install needs --agent ${AGENTS.join("|")}`, 2);
    const plan = planInstall(agent, root);
    if (plan.action === "unchanged") {
      io.out(`${plan.file}: already installed, nothing to change`);
      return 0;
    }
    io.out(diff(plan.before, plan.after, plan.file));
    if (!values.yes) {
      io.out("\nNothing written. Run again with --yes to apply this change.");
      return 0;
    }
    await applyInstall(plan);
    io.out(`\nwrote ${plan.file}`);
    return 0;
  }

  if (!existsSync(root)) throw new CliError(`root ${root} does not exist`, 2);
  if (command.name === "serve" && !values.mcp)
    throw new CliError("serve needs --mcp (the only server mode)", 2);
  const index = await CodeIndex.open(root, { offline: values.offline });

  switch (command.name) {
    case "serve":
      await serveMcp(index, io.stdin, io.stdout, VERSION);
      return 0;
    case "grammars": {
      const action = rest[0];
      if (action !== "list" && action !== "fetch")
        throw new CliError("usage: agent-code-graph grammars <list|fetch> [language...]", 2);
      const wanted = rest.slice(1);
      const unknown = wanted.filter((w) => !index.languageEntries.some((l) => l.name === w));
      if (unknown.length > 0) throw new CliError(`unknown language: ${unknown.join(", ")}`, 2);
      const entries = index.languageEntries.filter((l) => wanted.length === 0 || wanted.includes(l.name));
      for (const entry of entries) {
        if (action === "fetch") await index.fetchGrammar(entry);
        const cached = existsSync(grammarPath(entry));
        io.out(
          `${entry.name.padEnd(12)} ${cached ? "cached" : "not cached"}  ${entry.ext.join(",")}  sha256:${entry.sha256.slice(0, 12)}`,
        );
      }
      return 0;
    }
    default:
      break;
  }

  const stats = await index.refresh();
  switch (command.name) {
    case "index":
      io.out(
        json
          ? JSON.stringify(stats)
          : `indexed ${stats.files} files (parsed ${stats.parsed}, from cache ${stats.cached})`,
      );
      return 0;
    case "find":
      return printRows(io, index, index.findSymbol(need("name"), values.kind), json);
    case "refs":
      return printRows(io, index, index.findReferences(need("name")), json);
    case "outline":
      return printRows(io, index, index.outline(need("path")), json);
    case "map": {
      const map = repoMap(index, integer(values.budget, "--budget", 100, 200000, 2000), values.focus ?? []);
      if (json) io.out(JSON.stringify(map));
      else if (map.text !== "") io.out(map.text.replace(/\n$/, ""));
      return map.files === 0 ? 1 : 0;
    }
    default: {
      const found = impact(index, need("name"), integer(values.depth, "--depth", 1, 3, 2));
      if (json) io.out(JSON.stringify({ results: found }));
      else
        for (const i of found)
          io.out(
            `${"  ".repeat(i.depth - 1)}${i.name} ${index.multiRoot ? `${i.root}:` : ""}${i.path}:${i.line} (calls ${i.calls})`,
          );
      return found.length === 0 ? 1 : 0;
    }
  }
}
