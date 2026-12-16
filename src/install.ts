import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "./types.ts";

export const AGENTS = ["claude", "codex", "gemini"] as const;
export type Agent = (typeof AGENTS)[number];
export const SERVER_KEY = "agent-code-graph";
const ARGS = ["-y", "agent-code-graph", "serve", "--mcp"];

export interface Plan {
  agent: Agent;
  file: string;
  before: string | null;
  after: string;
  action: "create" | "update" | "unchanged";
}

function indentOf(text: string): string | number {
  const match = /^([ \t]+)\S/m.exec(text);
  if (!match) return 2;
  const indent = match[1] as string;
  return indent.includes("\t") ? "\t" : indent.length;
}

function jsonPlan(agent: Agent, file: string, entry: Json): Plan {
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  let data: Json = {};
  if (before !== null && before.trim() !== "") {
    try {
      data = JSON.parse(before) as Json;
    } catch (error) {
      throw new CliError(
        `${file} is not plain JSON (${(error as Error).message}); it may contain comments. Not touching it. Add the entry by hand: "${SERVER_KEY}": ${JSON.stringify(entry)}`,
        2,
      );
    }
    if (typeof data !== "object" || data === null || Array.isArray(data))
      throw new CliError(`${file} must hold a JSON object`, 2);
  }
  const servers = (data.mcpServers ?? {}) as Json;
  if (typeof servers !== "object" || servers === null || Array.isArray(servers))
    throw new CliError(`${file}: "mcpServers" must be an object`, 2);
  servers[SERVER_KEY] = entry;
  data.mcpServers = servers;
  const after = `${JSON.stringify(data, null, before ? indentOf(before) : 2)}\n`;
  return {
    agent,
    file,
    before,
    after,
    action: before === null ? "create" : before === after ? "unchanged" : "update",
  };
}

type Json = Record<string, unknown>;

const TABLE = `[mcp_servers.${SERVER_KEY}]\ncommand = "npx"\nargs = [${ARGS.map((a) => JSON.stringify(a)).join(", ")}]\n`;

function tomlPlan(file: string): Plan {
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const text = before ?? "";
  const header = new RegExp(`^\\[mcp_servers\\.(?:"${SERVER_KEY}"|${SERVER_KEY})\\][ \\t]*$`, "m");
  const found = header.exec(text);
  let after: string;
  if (found) {
    const start = found.index;
    const next = /^\[/m.exec(text.slice(start + found[0].length));
    const end = next ? start + found[0].length + next.index : text.length;
    after = `${text.slice(0, start)}${TABLE}${end < text.length ? "\n" : ""}${text.slice(end)}`;
  } else {
    after = `${text}${text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n"}${TABLE}`;
  }
  return {
    agent: "codex",
    file,
    before,
    after,
    action: before === null ? "create" : before === after ? "unchanged" : "update",
  };
}

/** What would change, without writing anything. */
export function planInstall(agent: Agent, cwd: string, home = homedir()): Plan {
  if (agent === "claude")
    return jsonPlan(agent, join(cwd, ".mcp.json"), { type: "stdio", command: "npx", args: ARGS });
  if (agent === "gemini")
    return jsonPlan(agent, join(cwd, ".gemini", "settings.json"), { command: "npx", args: ARGS });
  return tomlPlan(join(process.env.CODEX_HOME ?? join(home, ".codex"), "config.toml"));
}

/** A small line diff (longest common subsequence), enough to review a config change. */
export function diff(before: string | null, after: string, file: string): string {
  const a = before === null ? [] : before.replace(/\n$/, "").split("\n");
  const b = after.replace(/\n$/, "").split("\n");
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      (table[i] as number[])[j] =
        a[i] === b[j]
          ? ((table[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((table[i + 1] as number[])[j] as number, (table[i] as number[])[j + 1] as number);
    }
  }
  const out = [`--- ${before === null ? "/dev/null" : file}`, `+++ ${file}`];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(` ${a[i]}`);
      i++;
      j++;
    } else if (
      j < b.length &&
      (i === a.length ||
        ((table[i] as number[])[j + 1] as number) > ((table[i + 1] as number[])[j] as number))
    ) {
      out.push(`+${b[j++]}`);
    } else {
      out.push(`-${a[i++]}`);
    }
  }
  return out.join("\n");
}

export async function applyInstall(plan: Plan): Promise<void> {
  await mkdir(dirname(plan.file), { recursive: true });
  await writeFile(plan.file, plan.after);
}
