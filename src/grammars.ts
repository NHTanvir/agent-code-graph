import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CliError, type LangEntry } from "./types.ts";

export interface GrammarOptions {
  offline: boolean;
  /** Folder that relative local wasm paths in user entries resolve against. */
  baseDir: string;
  fetchImpl?: typeof fetch;
}

/** AGENT_CODE_GRAPH_CACHE, else the platform cache folder. */
export function cacheDir(): string {
  const override = process.env.AGENT_CODE_GRAPH_CACHE;
  if (override) return override;
  if (process.platform === "win32")
    return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "agent-code-graph");
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "agent-code-graph");
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function grammarPath(entry: LangEntry): string {
  return join(cacheDir(), "grammars", `${entry.sha256}.wasm`);
}

function verify(entry: LangEntry, bytes: Uint8Array, source: string): void {
  const actual = sha256(bytes);
  if (actual !== entry.sha256) {
    throw new CliError(
      `grammar "${entry.name}" from ${source} does not match its pinned sha256.\n  expected ${entry.sha256}\n  got      ${actual}\nNothing was cached. If you meant to change the grammar, update sha256 in agent-code-graph.json.`,
      3,
    );
  }
}

/** Grammar bytes for a language: from the cache, a local path, or one verified download. */
export async function loadGrammar(entry: LangEntry, options: GrammarOptions): Promise<Uint8Array> {
  const cached = grammarPath(entry);
  try {
    const bytes = await readFile(cached);
    if (sha256(bytes) === entry.sha256) return bytes;
  } catch {
    // not cached yet
  }
  let bytes: Uint8Array;
  let source = entry.wasmUrl;
  if (/^https?:\/\//.test(entry.wasmUrl)) {
    if (options.offline) {
      throw new CliError(
        `grammar "${entry.name}" is not cached and --offline is set. Run: agent-code-graph grammars fetch`,
        3,
      );
    }
    try {
      const response = await (options.fetchImpl ?? fetch)(entry.wasmUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      throw new CliError(
        `could not download grammar "${entry.name}" from ${entry.wasmUrl}: ${(error as Error).message}`,
        3,
      );
    }
  } else {
    source = resolve(options.baseDir, entry.wasmUrl.replace(/^file:\/\//, ""));
    try {
      bytes = await readFile(source);
    } catch (error) {
      throw new CliError(`cannot read grammar "${entry.name}" at ${source}: ${(error as Error).message}`, 3);
    }
  }
  verify(entry, bytes, source);
  await mkdir(join(cacheDir(), "grammars"), { recursive: true });
  const temp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temp, bytes);
  await rename(temp, cached);
  return bytes;
}
