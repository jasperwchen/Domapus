// Diffs benchmark results into markdown. Two files give before/after with
// deltas; three or more give a timeline.
//
//   node bench/compare.mjs results/baseline.json results/candidate.json
import { readFile } from "node:fs/promises";
import { SCHEMA_VERSION } from "./scenarios.mjs";

const args = process.argv.slice(2);
const files = args.filter((arg) => !arg.startsWith("--"));
const check = files.length === 2 && args.includes("--check");
if (files.length < 2) {
  console.error("need at least two result files");
  process.exit(1);
}

const results = [];
const invalid = [];
for (const f of files) {
  const r = JSON.parse(await readFile(f, "utf8"));
  // valid === undefined predates the gate: keep it, but don't claim it was checked.
  if (r.valid === false) invalid.push(r);
  else results.push(r);
}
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

// A result written before the interaction suite has no schemaVersion; that is
// version 1 by definition.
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
  ["TTFB", (s) => s.ttfb?.median, time],
  ["FCP", (s) => s.fcp?.median, time],
  ["LCP", (s) => s.lcp?.median, time, "speed"],
  ["First ZIP colour", (s) => s.firstZipColour?.median, time, "speed"],
  ["All ZIP colour", (s) => s.allZipColour?.median, time, "speed"],
  ["Hover ready", (s) => s.hoverReady?.median, time, "speed"],
  ["Total Blocking Time", (s) => s.tbt?.median, time, "speed"],
  ["Max long task", (s) => s.maxLongTask?.median, time],
  ["Long task count", (s) => s.longTaskCount?.median,
   { ...count, floor: (before) => Math.max(before / 10, 2) }],
  ["Transfer", (s) => s.transferTotal?.median,
   { ...size, fmt: (v) => `${(v / 1048576).toFixed(2)} MB`, floor: () => 2048 }, "download"],
  ["Bytes before first colour", (s) => s.gatingBytes?.median,
   { ...size, fmt: (v) => `${v.toLocaleString("en-US")} B`, floor: () => 0 }, "gating"],
  ["Requests", (s) => s.requestCount?.median, count],
  ["JS heap", (s) => s.heapBytes?.median, heap],
  ["JS heap after interaction", (s) => s.heapBytesAfterInteraction?.median, heap],
  ["Metric switch", (s) => s.metricSwitchMs?.median, time, "speed"],
  ["Worst interaction", (s) => s.worstInteractionMs?.median, time],
  ["LoAF blocking", (s) => s.loafBlockingMs?.median, time],
  ["CLS", (s) => s.cls?.median, { ...size, fmt: (v) => v.toFixed(3), floor: () => 0.01 }],
  ["Source reloads (must be 0)", (s) => s.sourceReloads?.max, { ...count, fmt: String }],
];

/** Interaction rows, rendered as their own table so the load numbers stay
 *  readable. Dropped frames is the headline: it is what "laggy" means. */
function scenarioTable(results) {
  const ids = [...new Set(results.flatMap((r) => Object.keys(r.summary.scenarios || {})))];
  const rows = ids.filter((id) => results.some((r) => r.summary.scenarios?.[id]?.durationMs));
  if (!rows.length) return;
  console.log(`\n**Interaction** — dropped frames (a frame over 25 ms), then worst frame\n`);
  console.log(`| Scenario | ${results.map((r) => esc(r.label)).join(" | ")} |`);
  console.log(`|---|${results.map(() => "---:").join("|")}|`);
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

const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

if (results.length === 2) {
  const [a, b] = results;
  const rows = [];
  const failures = [];
  let faster = false, slower = false;
  let download = "unchanged";
  for (const [name, get, { fmt, floor, less, more }, role] of ROWS) {
    const av = get(a.summary), bv = get(b.summary);
    if (av == null || bv == null) continue;
    const diff = bv - av;
    // Decimal subtraction can put a change exactly at the floor just over it (0.04 - 0.03).
    const changed = Math.abs(diff) - floor(av) > Number.EPSILON * Math.max(av, bv);
    const word = !changed ? "flat" : diff < 0 ? less : more;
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

  const speed = faster && slower ? "mixed" : faster ? "faster" : slower ? "slower" : "unchanged";
  console.log(`**Speed: ${speed} · Download: ${download}**`);
  if (check && failures.length) {
    console.log(`\nFails: ${failures.join("; ")}.`);
    process.exitCode = 1;
  }
  console.log(`\n### ${esc(a.label)} → ${esc(b.label)}\n`);
  console.log(
    `Conditions: net=${a.conditions.net} cpu=${a.conditions.cpu}x ` +
      `${a.conditions.viewport}, median of ${a.conditions.runs} runs\n`
  );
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
      const av = a.summary.marks?.[m]?.median, bv = b.summary.marks?.[m]?.median;
      console.log(`| \`${esc(m)}\` | ${av == null ? "—" : Math.round(av) + " ms"} | ${bv == null ? "—" : Math.round(bv) + " ms"} |`);
    }
  }
} else {
  console.log(`\n### Timeline — ${results.length} builds\n`);
  console.log(
    `Conditions: net=${results[0].conditions.net} cpu=${results[0].conditions.cpu}x ` +
      `${results[0].conditions.viewport}, median of ${results[0].conditions.runs} runs\n`
  );
  console.log(`| Metric | ${results.map((r) => esc(r.label)).join(" | ")} |`);
  console.log(`|---|${results.map(() => "---:").join("|")}|`);
  for (const [name, get, { fmt }] of ROWS) {
    const cells = results.map((r) => {
      const v = get(r.summary);
      return v == null ? "—" : fmt(v);
    });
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
