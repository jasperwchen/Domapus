// Historical builds must use their own shipped data: geometry formats changed between eras.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "./serve.mjs";

const BASE = "/Domapus/";
const PORT = 4319;

const DEFAULT_CHECKPOINTS = [
  // The 177 MB Leaflet builds need fewer runs to avoid exhausting memory.
  ["01-leaflet-geojson",   "87ca825", 3],  // v1.0.0, Leaflet + raw GeoJSON
  ["02-uncompressed-data", "65f9b2a", 4],  // "Serve data files uncompressed"
  ["03-pmtiles",           "87308f8", 5],  // "Unify metrics and implement PMTiles"
  ["04-d3-scales",         "ee9ea65", 5],  // "migrate to d3"
  ["05-web-worker",        "252ab1b", 5],  // "Web worker optimization"
  ["06-columnar-json",     "8e1c9fe", 5],  // "Implement columnar JSON format"
  ["07-lite-progressive",  "ac5e548", 5],  // "zcta lite data load"
  ["08-drop-legacy",       "740e927", 5],  // "drop legacy keyed format in worker"
  ["09-head",              "HEAD",    5],
];

const argv = process.argv.slice(2);
const keep = argv.includes("--keep");
const explicit = argv.filter((a) => !a.startsWith("--"));
const checkpoints = explicit.length
  ? explicit.map((sha) => [`hist-${sha.slice(0, 7)}`, sha, 5])
  : DEFAULT_CHECKPOINTS;

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

const done = [];
const skipped = [];

for (const [label, ref, nRuns = 5] of checkpoints) {
  let sha;
  try {
    sha = git("rev-parse", "--short", ref);
  } catch {
    skipped.push([label, ref, "commit not found"]);
    continue;
  }

  console.log(`\n=== ${label} (${sha}) ===`);
  // Resume: a finished checkpoint keeps its result file, so a crash costs one entry.
  if (existsSync(join("bench/results", label + ".json")) && !argv.includes("--force")) {
    console.log(`  ${label} (${sha}): already measured, skipping`);
    done.push(label);
    continue;
  }

  const wt = await mkdtemp(join(tmpdir(), `domapus-${label}-`));
  let server;
  try {
    git("worktree", "add", "--detach", "--force", wt, sha);
    if (!existsSync(join(wt, "package.json"))) throw new Error("no package.json at this commit");
    const opts = { cwd: wt, stdio: "pipe", shell: true };
    console.log("  installing…");
    execFileSync("npm", ["ci", "--no-audit", "--no-fund"], opts);
    console.log("  building…");
    // Old commits predate prune-dist: build with Vite directly.
    execFileSync("npx", ["vite", "build"], { ...opts, env: { ...process.env, NODE_ENV: "production" } });

    const dist = join(wt, "dist");
    if (!existsSync(dist)) throw new Error("build produced no dist/");

    // Keep historical transfer measurements on their original encoding policy.
    server = await serve(dist, BASE, PORT, false);
    console.log(`  serving http://localhost:${PORT}${BASE}`);

    // URL-state params did not exist in every era; run.mjs records whether pinning applied.
    await new Promise((ok, no) => {
      const p = spawn("node", ["bench/run.mjs", "--url", `http://localhost:${PORT}${BASE}`,
        "--label", label, "--runs", String(nRuns)], { stdio: "inherit", shell: false });
      p.on("exit", (c) => (c === 0 ? ok() : no(new Error(`run.mjs exited ${c}`))));
    });
    done.push(label);
  } catch (err) {
    const msg = (err.stderr?.toString() || err.message || "").split("\n")
      .slice(-3).join(" ").trim().slice(0, 200);
    console.log(`  SKIPPED: ${msg}`);
    skipped.push([label, sha, msg]);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    if (!keep) {
      try { git("worktree", "remove", "--force", wt); } catch { await rm(wt, { recursive: true, force: true }); }
    } else {
      console.log(`  worktree kept at ${wt}`);
    }
  }
}

console.log(`\n${done.length} benchmarked, ${skipped.length} skipped`);
for (const [l, s, why] of skipped) console.log(`  skip ${l} (${s}): ${why}`);
if (done.length > 1) {
  console.log(`\nnode bench/compare.mjs ${done.map((l) => `bench/results/${l}.json`).join(" ")}`);
}
