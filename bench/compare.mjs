// Two results produce deltas; three or more give a timeline.
import { readFile } from "node:fs/promises";
import { SCHEMA_VERSION } from "./scenarios.mjs";

const args = process.argv.slice(2);
const files = args.filter((arg) => !arg.startsWith("--"));
const check = files.length === 2 && args.includes("--check");
if (files.length < 2) {
  console.error("need at least two result files");
  process.exit(1);
}

const loaded = await Promise.all(files.map(async (f) => JSON.parse(await readFile(f, "utf8"))));
// Missing valid predates the gate and is still comparable.
const results = loaded.filter((r) => r.valid !== false);
const invalid = loaded.filter((r) => r.valid === false);
if (invalid.length) {
  if (check) console.log("**Benchmark invalid**");
  console.log(`
> **Excluded as invalid:**`);
  for (const r of invalid) console.log(`> - \`${r.label}\` — ${r.invalidReason ?? "marked invalid"}`);
}
if (results.length < 2) {
  if (!check) console.error(`
Only ${results.length} valid result(s); nothing to compare.`);
  process.exit(1);
}

// Results before the interaction suite have schema 1.
const schemaOf = (r) => r.schemaVersion ?? 1;
const schemas = [...new Set(results.map(schemaOf))];
if (schemas.length > 1) {
  console.error(`
Refusing to compare across metric-set versions: ${schemas.sort().join(" and ")}.

${results.map((r) => `  ${r.label.padEnd(24)} schema ${schemaOf(r)}`).join("\n")}

The two sets do not contain the same measurements, so a table lining them up
side by side would present "this metric did not exist then" as a change. This is
the guard the repo lacked when phase 0 and phase 3 stopped being comparable.

Re-run the older build with the current harness to get a schema ${SCHEMA_VERSION}
result for it, or compare only files that share a version.`);
  process.exit(1);
}

const time = {
  fmt: (v) => `${Math.round(v)} ms`,
  floor: (before) => Math.max(before / 10, 50),
  less: "faster", more: "SLOWER",
};
const size = { less: "smaller", more: "LARGER" };
const heap = {
  ...size,
  fmt: (v) => `${(v / 1048576).toFixed(1)} MB`,
  // The same build twice on a GitHub runner moved heap after interaction by 18.7%.
  floor: (before) => Math.max(before / 4, 5 * 1048576),
};
const count = {
  fmt: (v) => String(Math.round(v)),
  floor: () => 0,
  less: "fewer", more: "MORE",
};
const ROWS = [
  ["TTFB", "ttfb", time],
  ["FCP", "fcp", time],
  ["LCP", "lcp", time, "speed"],
  ["First ZIP colour", "firstZipColour", time, "speed"],
  ["All ZIP colour", "allZipColour", time, "speed"],
  ["Hover ready", "hoverReady", time, "speed"],
  ["Total Blocking Time", "tbt", time, "speed"],
  ["Max long task", "maxLongTask", time],
  ["Long task count", "longTaskCount",
   { ...count, floor: (before) => Math.max(before / 10, 2) }],
  ["Transfer", "transferTotal",
   { ...size, fmt: (v) => `${(v / 1048576).toFixed(2)} MB`, floor: () => 2048 }, "download"],
  ["Bytes before first colour", "gatingBytes",
   { ...size, fmt: (v) => `${v.toLocaleString("en-US")} B`, floor: () => 0 }, "gating"],
  ["Requests", "requestCount", count],
  ["JS heap", "heapBytes", heap],
  ["JS heap after interaction", "heapBytesAfterInteraction", heap],
  ["Metric switch", "metricSwitchMs", time, "speed"],
  ["Worst interaction", "worstInteractionMs", time],
  ["LoAF blocking", "loafBlockingMs", time],
  ["CLS", "cls", { ...size, fmt: (v) => v.toFixed(3), floor: () => 0.01 }],
  ["Source reloads (must be 0)", "sourceReloads", { ...count, fmt: String, statistic: "max" }],
];

const valueOf = (summary, key, { statistic = "median" }) => summary[key]?.[statistic];

function timelineHeader(name, results) {
  console.log(`| ${name} | ${results.map((r) => esc(r.label)).join(" | ")} |`);
  console.log(`|---|${results.map(() => "---:").join("|")}|`);
}

function conditions({ conditions: c }) {
  console.log(`Conditions: net=${c.net} cpu=${c.cpu}x ${c.viewport}, median of ${c.runs} runs\n`);
}

function scenarioTable(results) {
  const ids = [...new Set(results.flatMap((r) => Object.keys(r.summary.scenarios || {})))];
  const rows = ids.filter((id) => results.some((r) => r.summary.scenarios?.[id]?.durationMs));
  if (!rows.length) return;
  console.log(`\n**Interaction** — dropped frames (a frame over 25 ms), then worst frame\n`);
  timelineHeader("Scenario", results);
  for (const id of rows) {
    const cells = results.map((r) => {
      const v = r.summary.scenarios?.[id];
      if (!v?.durationMs) return "—";
      const dropped = v.dropped?.median;
      const worst = v.longestFrameMs?.median;
      return `${dropped ?? "—"} dropped, ${worst == null ? "—" : Math.round(worst) + " ms"}`;
    });
    console.log(`| \`${esc(id)}\` | ${cells.join(" | ")} |`);
  }
}

const fmtOrDash = (v, fmt) => v == null ? "—" : fmt(v);
const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

if (results.length === 2) {
  const [a, b] = results;
  const rows = [];
  const failures = [];
  let faster = false, slower = false;
  let download = "unchanged";
  for (const [name, key, spec, role] of ROWS) {
    const { fmt, floor, less, more } = spec;
    const av = valueOf(a.summary, key, spec), bv = valueOf(b.summary, key, spec);
    if (av == null || bv == null) continue;
    const diff = bv - av;
    // Decimal subtraction can put a change exactly at the floor just over it (0.04 - 0.03).
    const changed = Math.abs(diff) - floor(av) > Number.EPSILON * Math.max(av, bv);
    let word = "flat";
    if (changed) word = diff < 0 ? less : more;
    const pct = av === 0 ? null : (diff / av) * 100;
    const percent = pct == null ? "" : `${pct > 0 ? "+" : ""}${pct.toFixed(1)}% `;
    const factor = bv > 0 && av / bv >= 2 ? ` (${(av / bv).toFixed(1)}x)` : "";
    rows.push(`| ${name} | ${fmt(av)} | ${fmt(bv)} | ${percent}${word}${factor} |`);

    if (!changed) continue;
    if (role === "speed") {
      if (diff < 0) faster = true;
      else {
        slower = true;
        const by = pct == null ? fmt(diff) : `${pct.toFixed(1)}%`;
        failures.push(`${name} is ${by} slower`);
      }
    } else if (role === "download") {
      download = `${(Math.abs(diff) / 1024).toFixed(1)} KB ${word.toLowerCase()}`;
    } else if (role === "gating" && diff > 0) {
      failures.push(`bytes before first colour grew by ${fmt(diff)}`);
    }
  }
  const reloads = b.summary.sourceReloads?.max;
  if (reloads > 0) failures.push(`source reloads reached ${reloads} (must be 0)`);

  const speeds = [faster && "faster", slower && "slower"].filter(Boolean);
  const speed = speeds.length === 2 ? "mixed" : speeds[0] ?? "unchanged";
  console.log(`**Speed: ${speed} · Download: ${download}**`);
  if (check && failures.length) {
    console.log(`\nFails: ${failures.join("; ")}.`);
    process.exitCode = 1;
  }
  console.log(`\n### ${esc(a.label)} → ${esc(b.label)}\n`);
  conditions(a);
  if (JSON.stringify(a.conditions) !== JSON.stringify(b.conditions)) {
    console.log(`> **Conditions differ between the two runs — the comparison is not valid.**\n`);
  }
  console.log("| Metric | Before | After | Change |");
  console.log("|---|---:|---:|---:|");
  for (const row of rows) console.log(row);
  const marks = new Set([...Object.keys(a.summary.marks || {}), ...Object.keys(b.summary.marks || {})]);
  if (marks.size) {
    console.log("\n| Instrumented mark | Before | After |");
    console.log("|---|---:|---:|");
    for (const m of [...marks].sort()) {
      const cells = results.map((r) => fmtOrDash(r.summary.marks?.[m]?.median, time.fmt));
      console.log(`| \`${esc(m)}\` | ${cells.join(" | ")} |`);
    }
  }
} else {
  console.log(`\n### Timeline — ${results.length} builds\n`);
  conditions(results[0]);
  timelineHeader("Metric", results);
  for (const [name, key, spec] of ROWS) {
    const cells = results.map((r) => fmtOrDash(valueOf(r.summary, key, spec), spec.fmt));
    if (cells.every((c) => c === "—")) continue;
    console.log(`| ${name} | ${cells.join(" | ")} |`);
  }
}

scenarioTable(results);

const allWarnings = results.flatMap((r) => (r.warnings || []).map((w) => `${r.label}: ${w}`));
if (allWarnings.length) {
  console.log(`\n**Caveats**\n`);
  for (const w of [...new Set(allWarnings)]) console.log(`- ${w}`);
}
console.log();
