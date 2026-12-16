import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { END, render, START, unknownCommands } from "./docs-lib.ts";

const README = "README.md";

function markdownFiles(): string[] {
  const files = [README];
  for (const dir of ["docs", join("docs", "faq")]) {
    try {
      for (const name of readdirSync(dir)) if (name.endsWith(".md")) files.push(join(dir, name));
    } catch {
      // no such folder
    }
  }
  return files;
}

const check = process.argv.includes("--check");
const readme = readFileSync(README, "utf8");
const from = readme.indexOf(START);
const to = readme.indexOf(END);
if (from === -1 || to === -1) {
  console.error(`${README} needs ${START} and ${END} markers`);
  process.exit(1);
}
const next = readme.slice(0, from) + render() + readme.slice(to + END.length);
let failed = false;
if (check) {
  if (next !== readme) {
    console.error("README CLI reference is out of date. Run: npm run docs");
    failed = true;
  }
  for (const file of markdownFiles()) {
    const bad = unknownCommands(readFileSync(file, "utf8"));
    if (bad.length > 0) {
      console.error(`${file} mentions commands that do not exist: ${bad.join(", ")}`);
      failed = true;
    }
  }
  if (!failed) console.log("CLI docs are in sync");
  process.exit(failed ? 1 : 0);
}
writeFileSync(README, next);
console.log("README CLI reference updated");
