// Drop pipeline inputs and preview-only duplicates; keep preview.png and production screenshots.
import { rm, stat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { excludedInputs } from "./stage-public.mjs";

const args = process.argv.slice(2);
const isPreview = args.includes("--preview");
const DIST = args.find((a) => !a.startsWith("--")) ?? "dist";

const ALWAYS = excludedInputs.map((name) => `data/${name}`);
const PREVIEW_ONLY = ["show.png", "readme"];

let freed = 0;
for (const rel of isPreview ? [...ALWAYS, ...PREVIEW_ONLY] : ALWAYS) {
  const path = join(DIST, rel);
  try {
    const info = await stat(path);
    freed += info.isDirectory() ? await dirSize(path) : info.size;
    await rm(path, { recursive: true, force: true });
    console.log(`pruned ${rel}`);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}
console.log(`prune-dist: freed ${(freed / 1048576).toFixed(1)} MB from ${DIST}`);

async function dirSize(dir) {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    total += e.isDirectory() ? await dirSize(p) : (await stat(p)).size;
  }
  return total;
}
