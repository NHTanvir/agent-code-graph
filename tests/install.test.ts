import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyInstall, diff, planInstall } from "../src/install.ts";
import { tmp, write } from "./helpers.ts";

const ENTRY = { command: "npx", args: ["-y", "agent-code-graph", "serve", "--mcp"] };

describe("claude (.mcp.json)", () => {
  it("creates the file with a stdio entry", async () => {
    const root = tmp();
    const plan = planInstall("claude", root, tmp());
    expect(plan.action).toBe("create");
    expect(JSON.parse(plan.after)).toEqual({
      mcpServers: { "agent-code-graph": { type: "stdio", ...ENTRY } },
    });
    expect(existsSync(plan.file)).toBe(false);
    await applyInstall(plan);
    expect(planInstall("claude", root, tmp()).action).toBe("unchanged");
  });

  it("keeps other servers, other keys and the file's indentation", () => {
    const root = tmp();
    write(root, {
      ".mcp.json": '{\n    "other": 1,\n    "mcpServers": {\n        "files": { "command": "x" }\n    }\n}\n',
    });
    const plan = planInstall("claude", root, tmp());
    expect(plan.action).toBe("update");
    const parsed = JSON.parse(plan.after);
    expect(parsed.other).toBe(1);
    expect(Object.keys(parsed.mcpServers)).toEqual(["files", "agent-code-graph"]);
    expect(plan.after).toContain('\n    "other": 1');
  });

  it("replaces an outdated agent-code-graph entry", () => {
    const root = tmp();
    write(root, {
      ".mcp.json": JSON.stringify({ mcpServers: { "agent-code-graph": { command: "old" } } }, null, 2),
    });
    expect(JSON.parse(planInstall("claude", root, tmp()).after).mcpServers["agent-code-graph"].command).toBe(
      "npx",
    );
  });

  it("refuses to rewrite a file that is not plain JSON, and says what to add by hand", () => {
    const root = tmp();
    write(root, { ".mcp.json": '{\n  // comment\n  "mcpServers": {}\n}\n' });
    expect(() => planInstall("claude", root, tmp())).toThrowError(
      expect.objectContaining({ code: 2, message: expect.stringContaining("Not touching it") }),
    );
    write(root, { ".mcp.json": "[]" });
    expect(() => planInstall("claude", root, tmp())).toThrowError(/must hold a JSON object/);
    write(root, { ".mcp.json": '{"mcpServers": []}' });
    expect(() => planInstall("claude", root, tmp())).toThrowError(/"mcpServers" must be an object/);
  });
});

describe("gemini (.gemini/settings.json)", () => {
  it("writes the project settings file without a type field", async () => {
    const root = tmp();
    write(root, { ".gemini/settings.json": '{"theme": "dark"}\n' });
    const plan = planInstall("gemini", root, tmp());
    expect(plan.file).toBe(join(root, ".gemini", "settings.json"));
    expect(JSON.parse(plan.after)).toEqual({ theme: "dark", mcpServers: { "agent-code-graph": ENTRY } });
  });
});

describe("codex (config.toml)", () => {
  const TABLE =
    '[mcp_servers.agent-code-graph]\ncommand = "npx"\nargs = ["-y", "agent-code-graph", "serve", "--mcp"]\n';

  it("creates ~/.codex/config.toml when missing", () => {
    const home = tmp();
    const plan = planInstall("codex", tmp(), home);
    expect(plan.file).toBe(join(home, ".codex", "config.toml"));
    expect(plan).toMatchObject({ action: "create", after: TABLE });
  });

  it("appends to an existing file without touching it, and is then idempotent", async () => {
    const home = tmp();
    const existing = 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n';
    write(home, { ".codex/config.toml": existing });
    const plan = planInstall("codex", tmp(), home);
    expect(plan.after).toBe(`${existing}\n${TABLE}`);
    await applyInstall(plan);
    expect(planInstall("codex", tmp(), home).action).toBe("unchanged");
  });

  it("replaces only our table, keeping tables before and after it", () => {
    const home = tmp();
    write(home, {
      ".codex/config.toml": `[a]\nx = 1\n\n[mcp_servers.agent-code-graph]\ncommand = "old"\nargs = []\n\n[mcp_servers.after]\ncommand = "y"\n`,
    });
    const plan = planInstall("codex", tmp(), home);
    expect(plan.after).toBe(`[a]\nx = 1\n\n${TABLE}\n[mcp_servers.after]\ncommand = "y"\n`);
    expect(plan.action).toBe("update");
  });

  it("recognises the quoted table name and honours CODEX_HOME", () => {
    const home = tmp();
    write(home, { ".codex/config.toml": '[mcp_servers."agent-code-graph"]\ncommand = "old"\n' });
    expect(planInstall("codex", tmp(), home).after).toBe(TABLE);
    const custom = tmp();
    process.env.CODEX_HOME = custom;
    try {
      expect(planInstall("codex", tmp(), home).file).toBe(join(custom, "config.toml"));
    } finally {
      Reflect.deleteProperty(process.env, "CODEX_HOME");
    }
  });
});

describe("diff", () => {
  it("shows additions and removals with context", () => {
    expect(diff("a\nb\nc\n", "a\nB\nc\nd\n", "f")).toBe("--- f\n+++ f\n a\n-b\n+B\n c\n+d");
    expect(diff(null, "x\n", "f")).toBe("--- /dev/null\n+++ f\n+x");
  });

  it("round-trips a real change", () => {
    const root = tmp();
    writeFileSync(join(root, ".mcp.json"), '{\n  "mcpServers": {}\n}\n');
    const plan = planInstall("claude", root, tmp());
    const text = diff(plan.before, plan.after, plan.file);
    expect(text).toContain('+    "agent-code-graph": {');
    expect(readFileSync(plan.file, "utf8")).toBe('{\n  "mcpServers": {}\n}\n');
  });
});
