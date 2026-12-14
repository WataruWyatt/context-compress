#!/usr/bin/env node
// Usage:
//   node src/cli.mjs --budget 800 --query "リリース日と担当は？" meeting.txt
//   cat log.txt | node src/cli.mjs --ratio 0.3 --keep ERROR,期限
//   node src/cli.mjs --json --budget 500 notes.md
import { readFileSync } from "node:fs";
import { compressContext } from "./context-compress.mjs";

const args = process.argv.slice(2);
const opts = { keep: [] };
let json = false;
let file = null;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--budget") opts.budget = Number(args[++i]);
  else if (a === "--ratio") opts.ratio = Number(args[++i]);
  else if (a === "--query" || a === "-q") opts.query = args[++i];
  else if (a === "--keep") opts.keep.push(...String(args[++i]).split(",").filter(Boolean));
  else if (a === "--redundancy") opts.redundancy = Number(args[++i]);
  else if (a === "--json") json = true;
  else if (a === "--help" || a === "-h") {
    console.log("context-compress [--budget N] [--ratio 0.3] [--query TEXT] [--keep a,b] [--json] [file]");
    process.exit(0);
  } else file = a;
}

const input = file ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
const result = compressContext(input, opts);

if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(result.text);
  console.error(
    `\n[context-compress] ${result.stats.inputChars} -> ${result.stats.outputChars} chars ` +
    `(${(result.stats.ratio * 100).toFixed(1)}%), kept ${result.stats.kept}/${result.stats.units} sentences, ${result.stats.ms}ms`
  );
}
