// Preserve the first year and holder, widening single-year notices when needed.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Explicit files avoid rewriting third-party notices in node_modules or dist.
const FILES = ["LICENSE.md"];

const NOTICE = /(Copyright\s+)(\d{4})(?:\s*[-–]\s*(\d{4}))?(\s+\S)/g;

const argv = process.argv.slice(2);
const check = argv.includes("--check");
const yearArg = argv.indexOf("--year");
const target = yearArg >= 0 ? Number(argv[yearArg + 1]) : new Date().getFullYear();

if (!Number.isInteger(target) || target < 2000 || target > 2999) {
  console.error(`refusing to write an implausible year: ${target}`);
  process.exit(2);
}

const changed = [];
const problems = [];

for (const rel of FILES) {
  const path = join(ROOT, rel);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    problems.push(`${rel}: not found`);
    continue;
  }

  let found = 0;
  const next = text.replace(NOTICE, (whole, prefix, start, end, tail) => {
    found++;
    const startYear = Number(start);
    if (startYear > target) {
      problems.push(`${rel}: start year ${startYear} is after the target year ${target}`);
      return whole;
    }
    if (startYear === target) return `${prefix}${start}${tail}`;
    return `${prefix}${start}-${target}${tail}`;
  });

  if (found === 0) {
    problems.push(`${rel}: no "Copyright <year>" notice found — has the file changed shape?`);
    continue;
  }
  if (next !== text) {
    changed.push(rel);
    if (!check) writeFileSync(path, next, "utf8");
  }
}

if (problems.length) {
  console.error("PROBLEMS:\n  " + problems.join("\n  "));
  process.exit(2);
}

if (changed.length === 0) {
  console.log(`Copyright year already ${target} in ${FILES.join(", ")}.`);
  process.exit(0);
}

if (check) {
  console.error(`Copyright year is stale (should end ${target}): ${changed.join(", ")}`);
  console.error("Run: node scripts/update_license_year.mjs");
  process.exit(1);
}

console.log(`Updated copyright end year to ${target} in ${changed.join(", ")}.`);
