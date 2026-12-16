import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FileResult } from "./types.ts";

function valid(value: unknown): value is FileResult {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { defs?: unknown; refs?: unknown };
  return Array.isArray(v.defs) && Array.isArray(v.refs);
}

/** Per-file parse results keyed by git blob sha and extractor fingerprint, shared by all worktrees. */
export class BlobCache {
  constructor(private readonly dir: string) {}

  private file(blob: string, fingerprint: string): string {
    return join(this.dir, blob.slice(0, 2), `${blob}-${fingerprint}.json`);
  }

  async get(blob: string, fingerprint: string): Promise<FileResult | null> {
    const file = this.file(blob, fingerprint);
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      if (valid(parsed)) return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    }
    await rm(file, { force: true });
    return null;
  }

  /** Write to a temp file and rename, so a crash or a second process never leaves a torn entry. */
  async put(blob: string, fingerprint: string, result: FileResult): Promise<void> {
    const file = this.file(blob, fingerprint);
    await mkdir(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temp, JSON.stringify(result));
    await rename(temp, file);
  }
}
