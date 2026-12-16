import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { END, render, START, unknownCommands } from "../scripts/docs-lib.ts";
import { COMMANDS } from "../src/commands.ts";

describe("the README cannot drift from the command table", () => {
  it("the generated CLI reference is in the README", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toContain(render());
    expect(readme.indexOf(START)).toBeLessThan(readme.indexOf(END));
  });

  it("every command appears in the generated reference", () => {
    for (const command of COMMANDS)
      expect(render()).toContain(`agent-code-graph ${command.usage.replaceAll("|", "\\|")}`);
  });

  it("table cells escape pipes so the Markdown table holds together", () => {
    const row = render()
      .split("\n")
      .find((l) => l.includes("install --agent")) as string;
    expect(row.replaceAll("\\|", "").split("|").length).toBe(4);
  });

  it("flags a README that names a command which does not exist", () => {
    expect(unknownCommands("Run `agent-code-graph ui` to open it")).toEqual(["ui"]);
    expect(unknownCommands("```\nnpx -y agent-code-graph serve --mcp\nagent-code-graph watch\n```")).toEqual([
      "watch",
    ]);
    expect(unknownCommands("agent-code-graph is a tool, `agent-code-graph find x` works")).toEqual([]);
    expect(unknownCommands("see agent-code-graph.json and `agent-code-graph.json`")).toEqual([]);
  });

  it("no doc page mentions a missing command", () => {
    const files = [
      "README.md",
      ...["docs", "docs/faq"].flatMap((dir) =>
        readdirSync(dir)
          .filter((f) => f.endsWith(".md"))
          .map((f) => `${dir}/${f}`),
      ),
    ];
    for (const file of files)
      expect({ file, bad: unknownCommands(readFileSync(file, "utf8")) }).toEqual({ file, bad: [] });
  });

  it("the --check script passes now and fails when the README is stale", () => {
    const run = () =>
      spawnSync(
        process.execPath,
        ["--experimental-strip-types", "--no-warnings", "scripts/gen-cli-docs.ts", "--check"],
        { encoding: "utf8" },
      );
    expect(run()).toMatchObject({ status: 0 });
    const original = readFileSync("README.md", "utf8");
    try {
      writeFileSync("README.md", original.replace("Build or refresh the index", "Build the index"));
      const stale = run();
      expect(stale.status).toBe(1);
      expect(stale.stderr).toContain("README CLI reference is out of date");
      writeFileSync("README.md", `${original}\nRun \`agent-code-graph ui\`.\n`);
      expect(run().stderr).toContain("mentions commands that do not exist: ui");
    } finally {
      writeFileSync("README.md", original);
    }
    expect(run().status).toBe(0);
  });
});
