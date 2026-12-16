import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { globToRegExp, matchesAny } from "./glob.ts";

const run = promisify(execFile);
const MAX_BYTES = 1024 * 1024;
const ALWAYS_SKIP = new Set([".git", "node_modules"]);

export interface Listing {
  /** Posix paths relative to the root, with the blob sha of their current content. */
  files: { path: string; blob: string }[];
  /** `git rev-parse --git-common-dir`, shared by every worktree of the repository; null outside git. */
  commonDir: string | null;
}

/** Argv only, never a shell. */
async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run("git", args, { cwd, maxBuffer: 256 * 1024 * 1024, encoding: "utf8" });
    return stdout;
  } catch {
    return null;
  }
}

/** The id git gives a file's content; identical content hashes the same in every worktree. */
export function blobSha(content: Buffer): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

async function walk(dir: string, prefix: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (ALWAYS_SKIP.has(entry.name)) continue;
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await walk(join(dir, entry.name), rel, out);
    else if (entry.isFile()) out.push(rel);
  }
}

async function candidates(
  dir: string,
): Promise<{ paths: string[]; staged: Map<string, string>; commonDir: string | null }> {
  const common = await git(dir, ["rev-parse", "--git-common-dir"]);
  if (common === null) {
    const paths: string[] = [];
    await walk(dir, "", paths);
    return { paths, staged: new Map(), commonDir: null };
  }
  const staged = new Map<string, string>();
  const tracked = (await git(dir, ["ls-files", "-s", "-z"])) ?? "";
  for (const record of tracked.split("\0")) {
    const match = /^(\d+) ([0-9a-f]+) \d\t(.*)$/s.exec(record);
    if (match && match[1] !== "120000" && match[1] !== "160000")
      staged.set(match[3] as string, match[2] as string);
  }
  const split = async (args: string[]): Promise<string[]> =>
    ((await git(dir, args)) ?? "").split("\0").filter(Boolean);
  const modified = new Set(await split(["ls-files", "-m", "-z"]));
  const deleted = new Set(await split(["ls-files", "-d", "-z"]));
  const untracked = await split(["ls-files", "-o", "--exclude-standard", "-z"]);
  for (const path of deleted) staged.delete(path);
  for (const path of modified) staged.delete(path);
  const paths = [...staged.keys(), ...[...modified].filter((p) => !deleted.has(p)), ...untracked];
  return { paths, staged, commonDir: resolve(dir, common.trim()) };
}

/**
 * List the indexable files of one root. Unchanged tracked files take their blob sha from the index
 * without being read; modified and untracked files are hashed as git would.
 */
export async function listFiles(
  dir: string,
  accepts: (path: string) => boolean,
  exclude: string[],
): Promise<Listing> {
  const skip = exclude.map(globToRegExp);
  const { paths, staged, commonDir } = await candidates(dir);
  const files: { path: string; blob: string }[] = [];
  for (const path of [...new Set(paths)].sort()) {
    if (!accepts(path) || matchesAny(path, skip)) continue;
    const known = staged.get(path);
    try {
      const info = await stat(join(dir, path));
      if (!info.isFile() || info.size > MAX_BYTES) continue;
      files.push({ path, blob: known ?? blobSha(await readFile(join(dir, path))) });
    } catch {
      // vanished between listing and reading
    }
  }
  return { files, commonDir };
}
