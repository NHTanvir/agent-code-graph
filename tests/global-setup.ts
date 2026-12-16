import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { loadGrammar } from "../src/grammars.ts";
import { BUILTIN_LANGUAGES } from "../src/languages.ts";

/** Fetch every built-in grammar once (sha256-verified, then cached) and build the CLI bundle. */
export default async function setup(): Promise<void> {
  process.env.AGENT_CODE_GRAPH_CACHE = resolve(".grammar-cache");
  for (const entry of BUILTIN_LANGUAGES) await loadGrammar(entry, { offline: false, baseDir: "." });
  execFileSync(process.execPath, ["scripts/build.mjs"], { stdio: "inherit" });
}
