import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { CodeIndex } from "../src/index.ts";
import { handleMessage, SUPPORTED_VERSIONS, serveMcp, TOOLS } from "../src/mcp.ts";
import { makeRepo, PY } from "./helpers.ts";

async function transcript(root: string, lines: string[]): Promise<Record<string, unknown>[]> {
  const index = await CodeIndex.open(root, { offline: true });
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on("data", (c: Buffer) => chunks.push(c.toString()));
  const done = serveMcp(index, input, output, "9.9.9");
  for (const line of lines) input.write(`${line}\n`);
  input.end();
  await done;
  return chunks
    .join("")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const call = (id: number, name: string, args: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

describe("MCP transcript over newline-delimited stdio", () => {
  it("initialize, initialized, tools/list, tools/call, ping", async () => {
    const root = makeRepo(PY);
    const replies = await transcript(root, [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      call(4, "find_symbol", { name: "helper" }),
      call(5, "find_references", { name: "helper" }),
      call(6, "file_outline", { path: "util.py" }),
      call(7, "impact", { name: "helper" }),
      call(8, "repo_map", { budget_tokens: 500 }),
    ]);
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(replies[0]).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "agent-code-graph", version: "9.9.9" },
      },
    });
    expect(replies[1]).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    const tools = (replies[2] as unknown as { result: { tools: { name: string }[] } }).result.tools;
    expect(tools.map((t) => t.name)).toEqual([
      "find_symbol",
      "find_references",
      "file_outline",
      "repo_map",
      "impact",
    ]);
    const text = (n: number) =>
      (replies[n] as unknown as { result: { content: { text: string }[] } }).result.content[0]?.text;
    expect(text(3)).toBe("util.py:1 function helper");
    expect(text(4)).toBe("cart.py:6 reference helper");
    expect(text(5)).toBe("util.py:1 function helper\nutil.py:5 function unused");
    expect(text(6)).toBe("add_item cart.py:5 (calls helper)");
    expect(text(7)).toContain("util.py\n  1 function helper");
    expect(
      (replies[3] as unknown as { result: { structuredContent: unknown } }).result.structuredContent,
    ).toEqual({
      results: [{ root: "main", path: "util.py", line: 1, kind: "function", name: "helper" }],
    });
  });

  it("negotiates the protocol version", async () => {
    const root = makeRepo(PY);
    const index = await CodeIndex.open(root, { offline: true });
    const reply = async (v: unknown) =>
      (
        (await handleMessage(
          index,
          { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: v } },
          "1",
        )) as { result: { protocolVersion: string } }
      ).result.protocolVersion;
    for (const version of SUPPORTED_VERSIONS) expect(await reply(version)).toBe(version);
    expect(await reply("1999-01-01")).toBe(SUPPORTED_VERSIONS[0]);
    expect(await reply(undefined)).toBe(SUPPORTED_VERSIONS[0]);
  });

  it("protocol errors use JSON-RPC codes and never crash the loop", async () => {
    const replies = await transcript(makeRepo(PY), [
      "{not json",
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "no/such" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "no_such_tool" } }),
      JSON.stringify([{ jsonrpc: "2.0", id: 3, method: "ping" }]),
      JSON.stringify({ id: 4, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/whatever" }),
      "",
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping" }),
    ]);
    const codes = replies.map((r) => (r.error as { code: number } | undefined)?.code);
    expect(codes).toEqual([-32700, -32601, -32602, -32600, -32600, undefined]);
    expect(replies.at(-1)).toEqual({ jsonrpc: "2.0", id: 5, result: {} });
  });

  it("tool input problems come back as isError results the model can read", async () => {
    const replies = await transcript(makeRepo(PY), [
      call(1, "find_symbol", {}),
      call(2, "find_symbol", { name: 42 }),
      call(3, "impact", { name: "x", depth: 9 }),
      call(4, "repo_map", { budget_tokens: 5 }),
      call(5, "repo_map", { focus_files: "a.py" }),
      call(6, "find_symbol", { name: "x", kind: 7 }),
      call(7, "find_symbol", { name: "no_such_symbol" }),
    ]);
    const result = (n: number) => replies[n]?.result as { isError?: boolean; content: { text: string }[] };
    expect(result(0)).toMatchObject({
      isError: true,
      content: [{ text: "name must be a non-empty string" }],
    });
    expect(result(1).isError).toBe(true);
    expect(result(2).content[0]?.text).toBe("depth must be an integer from 1 to 3");
    expect(result(3).content[0]?.text).toBe("budget_tokens must be an integer from 100 to 200000");
    expect(result(4).content[0]?.text).toBe("focus_files must be an array of strings");
    expect(result(5).content[0]?.text).toBe("kind must be a string");
    expect(result(6)).toMatchObject({ content: [{ text: "no results" }] });
    expect(result(6).isError).toBeUndefined();
  });

  it("every tool advertises a JSON schema with its required fields", () => {
    for (const tool of TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.description.length).toBeGreaterThan(20);
    }
    expect(TOOLS.find((t) => t.name === "impact")?.inputSchema).toMatchObject({ required: ["name"] });
  });

  it("a tool call sees files changed after the server started", async () => {
    const root = makeRepo(PY);
    const index = await CodeIndex.open(root, { offline: true });
    const find = async () =>
      (
        (await handleMessage(index, JSON.parse(call(1, "find_symbol", { name: "late_addition" })), "1")) as {
          result: { content: { text: string }[] };
        }
      ).result.content[0]?.text;
    expect(await find()).toBe("no results");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${root}/late.py`, "def late_addition():\n    pass\n");
    expect(await find()).toBe("late.py:1 function late_addition");
  });
});

describe("official MCP client against the built server", () => {
  it("lists and calls tools over a real stdio child process", async () => {
    const root = makeRepo(PY);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    const client = new Client({ name: "sdk-test", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli.js"), "serve", "--mcp", "--root", root, "--offline"],
      env,
      stderr: "pipe",
    });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toMatchObject({ name: "agent-code-graph" });
      const listed = await client.listTools();
      expect(listed.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
      const found = await client.callTool({ name: "find_symbol", arguments: { name: "Cart" } });
      expect(found.isError).toBeFalsy();
      expect((found.content as { text: string }[])[0]?.text).toBe("cart.py:4 class Cart");
      expect(found.structuredContent).toEqual({
        results: [{ root: "main", path: "cart.py", line: 4, kind: "class", name: "Cart" }],
      });
      const bad = await client.callTool({ name: "impact", arguments: { name: "helper", depth: 99 } });
      expect(bad.isError).toBe(true);
      await expect(client.callTool({ name: "no_such_tool", arguments: {} })).rejects.toThrow(/Unknown tool/);
      await client.ping();
    } finally {
      await client.close();
    }
  });

  it("stdout carries only protocol messages (logs go to stderr)", async () => {
    const root = makeRepo(PY);
    const { spawn } = await import("node:child_process");
    const child = spawn(
      process.execPath,
      [resolve("dist/cli.js"), "serve", "--mcp", "--root", root, "--offline"],
      { env: process.env },
    );
    let stdout = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString();
    });
    child.stdin.write(`${call(1, "find_symbol", { name: "Cart" })}\n`);
    child.stdin.end();
    await new Promise((done) => child.on("close", done));
    const lines = stdout.split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string).jsonrpc).toBe("2.0");
  });
});
