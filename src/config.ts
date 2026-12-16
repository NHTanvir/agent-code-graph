import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError, type LangEntry, type UserConfig } from "./types.ts";

export const CONFIG_FILE = "agent-code-graph.json";

function fail(message: string): never {
  throw new CliError(`${CONFIG_FILE}: ${message}`, 2);
}

function strings(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    fail(`"${field}" must be an array of strings`);
  }
  return value as string[];
}

function language(raw: unknown, index: number): LangEntry {
  const where = `languages[${index}]`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) fail(`${where} must be an object`);
  const entry = raw as Record<string, unknown>;
  if (typeof entry.name !== "string" || !/^[a-z0-9_-]+$/.test(entry.name)) {
    fail(`${where}.name must be a lowercase name such as "elixir"`);
  }
  const ext = strings(entry.ext, `${where}.ext`);
  if (ext.length === 0 || ext.some((e) => !e.startsWith("."))) {
    fail(`${where}.ext must list extensions that start with a dot, for example [".ex", ".exs"]`);
  }
  if (typeof entry.wasmUrl !== "string" || entry.wasmUrl === "") {
    fail(`${where}.wasmUrl must be an https URL or a path to a grammar .wasm file`);
  }
  if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    fail(`${where}.sha256 must be the 64-character lowercase sha256 of the .wasm file`);
  }
  const queries =
    typeof entry.tagsQuery === "string" ? [entry.tagsQuery] : strings(entry.tagsQuery, `${where}.tagsQuery`);
  if (queries.length === 0) fail(`${where}.tagsQuery must name a tags.scm file`);
  return { name: entry.name, ext, wasmUrl: entry.wasmUrl, sha256: entry.sha256, tagsQuery: queries };
}

/** Read agent-code-graph.json from a root; a missing file means defaults. */
export function loadConfig(rootDir: string): UserConfig {
  const file = join(rootDir, CONFIG_FILE);
  if (!existsSync(file)) return { paths: [], exclude: [], languages: [] };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`not valid JSON (${(error as Error).message})`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) fail("must contain a JSON object");
  const raw = data as Record<string, unknown>;
  const known = new Set(["paths", "exclude", "languages"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) fail(`unknown key "${key}" (allowed: paths, exclude, languages)`);
  }
  const languages = raw.languages === undefined ? [] : raw.languages;
  if (!Array.isArray(languages)) fail(`"languages" must be an array`);
  return {
    paths: strings(raw.paths, "paths"),
    exclude: strings(raw.exclude, "exclude"),
    languages: languages.map(language),
  };
}
