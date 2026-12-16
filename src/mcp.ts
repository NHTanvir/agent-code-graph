import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { impact } from "./impact.ts";
import type { CodeIndex } from "./index.ts";
import { repoMap } from "./rank.ts";
import { CliError, formatRow, type Row } from "./types.ts";

export const SERVER_NAME = "agent-code-graph";
export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Json = Record<string, unknown>;

const stringProp = (description: string) => ({ type: "string", description });

export const TOOLS = [
  {
    name: "find_symbol",
    description: "Find where a function, class, method or other symbol is defined, by name.",
    inputSchema: {
      type: "object",
      properties: {
        name: stringProp("Symbol name"),
        kind: stringProp("Optional kind filter, e.g. function, class, method"),
      },
      required: ["name"],
    },
  },
  {
    name: "find_references",
    description: "Find every place a name is referenced. Matching is by name, not by resolved type.",
    inputSchema: { type: "object", properties: { name: stringProp("Name to look up") }, required: ["name"] },
  },
  {
    name: "file_outline",
    description: "List the symbols defined in one file, in order.",
    inputSchema: {
      type: "object",
      properties: { path: stringProp("File path relative to a project root") },
      required: ["path"],
    },
  },
  {
    name: "repo_map",
    description: "A ranked map of the most-referenced files and their symbols, sized to a token budget.",
    inputSchema: {
      type: "object",
      properties: {
        budget_tokens: { type: "integer", minimum: 100, description: "Token budget (default 2000)" },
        focus_files: { type: "array", items: { type: "string" }, description: "Rank around these files" },
      },
    },
  },
  {
    name: "impact",
    description: "Who calls this name, and who calls those callers (by name), up to depth 3.",
    inputSchema: {
      type: "object",
      properties: {
        name: stringProp("Name to analyse"),
        depth: { type: "integer", minimum: 1, maximum: 3, description: "Levels (default 2)" },
      },
      required: ["name"],
    },
  },
];

function fail(text: string): Json {
  return { content: [{ type: "text", text }], isError: true };
}

function ok(text: string, structured: Json): Json {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

function rows(index: CodeIndex, found: Row[]): Json {
  if (found.length === 0) return ok("no results", { results: [] });
  return ok(found.map((r) => formatRow(r, index.multiRoot)).join("\n"), { results: found });
}

function requireString(args: Json, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "")
    throw new CliError(`${key} must be a non-empty string`, 2);
  return value;
}

function optionalInt(args: Json, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new CliError(`${key} must be an integer from ${min} to ${max}`, 2);
  }
  return value;
}

async function callTool(index: CodeIndex, name: string, args: Json): Promise<Json> {
  try {
    await index.refresh();
    switch (name) {
      case "find_symbol": {
        const kind = args.kind;
        if (kind !== undefined && typeof kind !== "string") throw new CliError("kind must be a string", 2);
        return rows(index, index.findSymbol(requireString(args, "name"), kind));
      }
      case "find_references":
        return rows(index, index.findReferences(requireString(args, "name")));
      case "file_outline":
        return rows(index, index.outline(requireString(args, "path")));
      case "repo_map": {
        const focus = args.focus_files;
        if (focus !== undefined && (!Array.isArray(focus) || focus.some((f) => typeof f !== "string"))) {
          throw new CliError("focus_files must be an array of strings", 2);
        }
        const map = repoMap(
          index,
          optionalInt(args, "budget_tokens", 100, 200000) ?? 2000,
          focus as string[] | undefined,
        );
        return ok(map.text === "" ? "no results" : map.text, {
          tokens: map.tokens,
          files: map.files,
          omitted: map.omitted,
        });
      }
      default: {
        const found = impact(index, requireString(args, "name"), optionalInt(args, "depth", 1, 3));
        if (found.length === 0) return ok("no results", { results: [] });
        const text = found
          .map(
            (i) =>
              `${"  ".repeat(i.depth - 1)}${i.name} ${i.root === "main" && !index.multiRoot ? "" : `${i.root}:`}${i.path}:${i.line} (calls ${i.calls})`,
          )
          .join("\n");
        return ok(text, { results: found });
      }
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

function result(id: unknown, value: Json): Json {
  return { jsonrpc: "2.0", id, result: value };
}

function error(id: unknown, code: number, message: string): Json {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** One JSON-RPC message in, one response out (undefined for notifications). */
export async function handleMessage(
  index: CodeIndex,
  message: unknown,
  version: string,
): Promise<Json | undefined> {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return error(null, -32600, "Invalid Request: expected a single JSON-RPC object");
  }
  const request = message as Json;
  const hasId = "id" in request;
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return hasId ? error(request.id, -32600, "Invalid Request") : undefined;
  }
  if (!hasId) return undefined;
  const params = (
    typeof request.params === "object" && request.params !== null ? request.params : {}
  ) as Json;
  switch (request.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return result(request.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : (SUPPORTED_VERSIONS[0] as string),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version },
      });
    }
    case "ping":
      return result(request.id, {});
    case "tools/list":
      return result(request.id, { tools: TOOLS });
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string" || !TOOLS.some((tool) => tool.name === name)) {
        return error(request.id, -32602, `Unknown tool: ${String(name)}`);
      }
      const args = (
        typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {}
      ) as Json;
      return result(request.id, await callTool(index, name, args));
    }
    default:
      return error(request.id, -32601, `Method not found: ${request.method}`);
  }
}

/** Newline-delimited JSON-RPC on stdio. Only protocol messages go to the output stream. */
export async function serveMcp(
  index: CodeIndex,
  input: Readable,
  output: Writable,
  version: string,
): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of lines) {
    if (line.trim() === "") continue;
    let response: Json | undefined;
    try {
      response = await handleMessage(index, JSON.parse(line), version);
    } catch (parseError) {
      response = error(null, -32700, `Parse error: ${(parseError as Error).message}`);
    }
    if (response) output.write(`${JSON.stringify(response)}\n`);
  }
}
