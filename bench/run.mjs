// Cold loads and interactions under pinned CPU/network. See bench/README.md for usage.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { COLLECTOR } from "./collector.mjs";
import { runScenarios, SCENARIO_IDS, SCHEMA_VERSION } from "./scenarios.mjs";

const MAP_TIMINGS = ["firstZipColour", "allZipColour", "hoverReady"];

// Stable metric keys; unavailable measurements stay null. Bump SCHEMA_VERSION on redefinition.
const METRIC_KEYS = [
  "ttfb", "fcp", "lcp", "cls", "domContentLoaded", "loadEvent", "wallMs",
  ...MAP_TIMINGS,
  "tbt", "maxLongTask", "longTaskCount", "loafCount", "loafBlockingMs",
  "transferTotal", "gatingBytes", "gatingBytesLegacy", "requestCount",
  "worstInteractionMs", "heapBytes", "heapBytesAfterInteraction",
  // Writes and skips together distinguish a completed paint from a painter that never ran.
  "sourceReloads", "featureStateWrites", "featureStateSkipped",
];

// Pin viewport because PMTiles range volume depends on it.
const PINNED_VIEW = "lat=39.5&lng=-98.35&zoom=4&metric=zhvi";

// Count only files that gate first colour; the snapshot now loads independently.
const GATES_FIRST_COLOR = /\/paint\/[^/]+\.u8(\?|$)|\/manifest\.json(\?|$)/;

// Keep the old snapshot gate for comparison with historical baselines.
const GATES_FIRST_COLOR_LEGACY = /zip-data\.json/;

const RESOURCE_KINDS = [
  [/\.pmtiles/, "pmtiles"],
  [/geojson|topojson/, "data-geojson"],
  [/zip-data|last_updated/, "data-json"],
  [/basemaps\.cartocdn|\/tiles?\//, "basemap"],
  [/\.js$/, "js"],
  [/\.css$/, "css"],
];

const NET = {
  slow4g: { downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, latency: 150 },
  cable:  { downloadThroughput: (5 * 1024 * 1024) / 8,   uploadThroughput: (1 * 1024 * 1024) / 8, latency: 28 },
  none:   null,
};

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const url = arg("url");
if (!url) {
  console.error("--url is required");
  process.exit(1);
}
const runs = Number(arg("runs", "10"));
const netName = arg("net", "slow4g");
const cpuRate = Number(arg("cpu", "4"));
const [vw, vh] = arg("viewport", "1440x900").split("x").map(Number);
const outDir = arg("out", "bench/results");
const label = arg("label", new URL(url).hostname.replace(/\W+/g, "-"));
const pin = !flag("no-pin");

const target = pin ? `${url}${url.includes("?") ? "&" : "?"}${PINNED_VIEW}` : url;

const skipScenarios = flag("no-interaction");
const channel = arg("channel");
const headed = flag("headed");

function gitSha() {
  try { return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); }
  catch { return null; }
}

async function webglRenderer(b) {
  const page = await b.newPage();
  const r = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unknown";
  });
  await page.close();
  return r;
}

function stats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const at = (q) => v[Math.min(v.length - 1, Math.floor(q * (v.length - 1)))];
  return { median: at(0.5), p95: at(0.95), min: v[0], max: v[v.length - 1], n: v.length };
}

// Fresh context for every cold load.
async function measureOnce(browser) {
  const context = await browser.newContext({
    viewport: { width: vw, height: vh },
    // Chromium's default UA advertises HeadlessChrome; some CDNs vary on it.
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();
  await page.addInitScript(COLLECTOR);

  // Main-thread resource timing misses worker fetches; count Playwright responses.
  const responses = [];
  page.on("response", (r) => responses.push(r));

  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  if (NET[netName]) await cdp.send("Network.emulateNetworkConditions", { offline: false, ...NET[netName] });
  if (cpuRate > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });

  const t0 = Date.now();
  await page.goto(target, { waitUntil: "load", timeout: 180_000 });

  // Missing marks are recorded below.
  await page.waitForFunction(() =>
    performance.getEntriesByName("map:allZipColour", "mark").length > 0 &&
    performance.getEntriesByName("data:storeReady", "mark").length > 0,
  undefined, { timeout: 180_000 }).catch(() => {});

  // Let background requests settle so the transfer totals include them.
  {
    let last = -1, stable = 0;
    for (let i = 0; i < 90 && stable < 3; i++) {
      const n = await page.evaluate(() => performance.getEntriesByType("resource").length);
      stable = n === last ? stable + 1 : 0;
      last = n;
      await page.waitForTimeout(1000);
    }
  }
  const wallMs = Date.now() - t0;

  const metrics = await page.evaluate(() => {
    const b = window.__bench;
    const nav = performance.getEntriesByType("navigation")[0] || {};
    const res = performance.getEntriesByType("resource");

    const tbt = b.longTasks.reduce((sum, t) => sum + Math.max(0, t.dur - 50), 0);
    const maxLongTask = b.longTasks.reduce((m, t) => Math.max(m, t.dur), 0);

    const marks = {};
    for (const m of performance.getEntriesByType("measure")) marks[m.name] = m.duration;
    const markTime = (name) => performance.getEntriesByName(name, "mark")[0]?.startTime ?? null;

    return {
      ttfb: nav.responseStart || null,
      fcp: b.fcp,
      lcp: b.lcp,
      firstZipColour: markTime("map:firstZipColour"),
      allZipColour: markTime("map:allZipColour"),
      hoverReady: markTime("data:storeReady"),
      cls: b.cls,
      tbt,
      maxLongTask,
      longTaskCount: b.longTasks.length,
      loafCount: b.loafSupported ? b.loafs.length : null,
      loafBlockingMs: b.loafSupported
        ? b.loafs.reduce((s, l) => s + l.blocking, 0)
        : null,
      domContentLoaded: nav.domContentLoadedEventEnd || 0,
      loadEvent: nav.loadEventEnd || 0,
      mainThreadResourceCount: res.length,
      marks,
      pinnedViewApplied: location.search.includes("zoom="),
    };
  });
  const painted = metrics.allZipColour !== null;

  const byKind = {};
  let transferTotal = 0;
  let gatingBytes = 0;
  let gatingBytesLegacy = 0;
  for (const r of responses) {
    let bytes = 0;
    try { bytes = (await r.request().sizes()).responseBodySize || 0; } catch { /* aborted */ }
    transferTotal += bytes;
    const u = r.url();
    if (GATES_FIRST_COLOR.test(u)) gatingBytes += bytes;
    if (GATES_FIRST_COLOR_LEGACY.test(u)) gatingBytesLegacy += bytes;
    const kind = RESOURCE_KINDS.find(([pattern]) => pattern.test(u))?.[1] ?? "other";
    byKind[kind] = (byKind[kind] || 0) + bytes;
  }
  const requestCount = responses.length;

  const heap = () => cdp.send("Runtime.getHeapUsage").then((r) => r.usedSize).catch(() => null);
  const heapBytes = await heap();
  const notes = [];
  const scenarios = skipScenarios
    ? Object.fromEntries(SCENARIO_IDS.map((id) => [id, null]))
    : await runScenarios(page, { onNote: (m) => notes.push(m) });

  // Schema 2 reads the app repaint measure; schema 1 measured Playwright wall time.
  const metricSwitchMs = await page.evaluate(() => {
    const es = performance.getEntriesByName("map:metricSwitch");
    if (!es.length) return null;
    const d = es.map((e) => e.duration).sort((a, b) => a - b);
    return d[Math.floor(d.length / 2)];
  });

  // Compare heap before and after interactions for leaks.
  const heapBytesAfterInteraction = await page.waitForTimeout(3000).then(heap).catch(() => null);

  // Invariants the app instruments for itself. Absent on an uninstrumented build,
  // which is a null and not a pass.
  const invariants = await page.evaluate(() => {
    const perf = window.__domapusPerf;
    if (!perf) return { sourceReloads: null, featureStateWrites: null, featureStateSkipped: null };
    let writes = null, skipped = null;
    try {
      const detail = performance.getEntriesByName("map:applyChoropleth").at(-1)?.detail;
      writes = detail?.writes ?? null;
      skipped = detail?.skipped ?? null;
    } catch { /* detail not exposed on this build */ }
    return {
      sourceReloads: perf.counterValue?.("map:sourceReload") ?? null,
      featureStateWrites: writes,
      featureStateSkipped: skipped,
    };
  });

  const worstInteractionMs = await page.evaluate(() => {
    const b = window.__bench;
    if (!b.eventTimingSupported || !b.events.length) return null;
    return b.events.reduce((m, e) => Math.max(m, e.dur), 0);
  });

  await context.close();
  return {
    ...metrics, ...invariants,
    transferTotal, gatingBytes, gatingBytesLegacy, byKind, requestCount,
    heapBytes, heapBytesAfterInteraction, worstInteractionMs,
    metricSwitchMs, wallMs, painted, scenarios, notes,
  };
}

const browser = await chromium.launch({ channel, headless: !headed });
const renderer = channel || headed ? await webglRenderer(browser) : null;
const samples = [];
const formatMs = (value) => value == null ? "n/a" : `${Math.round(value)} ms`;
console.log(`\n${label}  ${target}`);
console.log(`net=${netName} cpu=${cpuRate}x viewport=${vw}x${vh} runs=${runs} (+1 discarded warm-up)\n`);
if (renderer) console.log(`renderer ${renderer}${headed ? " (headed)" : ""}\n`);

for (let i = 0; i <= runs; i++) {
  const s = await measureOnce(browser);
  if (i === 0) {
    console.log(`  warm-up discarded (CDN/DNS priming)`);
    continue;
  }
  samples.push(s);
  console.log(
    `  run ${String(i).padStart(2)}  LCP ${formatMs(s.lcp)}  ` +
      MAP_TIMINGS.map((k) => `${k} ${formatMs(s[k])}  `).join("") +
      `TBT ${Math.round(s.tbt)}ms  ` +
      `transfer ${(s.transferTotal / 1048576).toFixed(2)}MB  ${s.painted ? "" : "[MAP NEVER PAINTED] "}` +
      `${s.pinnedViewApplied ? "" : "[VIEW NOT PINNED]"}`
  );
}
await browser.close();

const summarize = (keys, get, rows = samples) => Object.fromEntries(keys.map((key) =>
  [key, stats(rows.map((row) => get(row, key)))]));
const summary = summarize([...METRIC_KEYS, "metricSwitchMs"], (s, k) => s[k]);

summary.scenarios = Object.fromEntries(SCENARIO_IDS.map((id) => {
  const rows = samples.map((s) => s.scenarios?.[id]).filter(Boolean);
  const fields = ["durationMs", "dropped", "longestFrameMs", "p95FrameMs", "loafBlockingMs"];
  return [id, rows.length ? summarize(fields, (r, f) => r[f], rows) : null];
}));
const keysOf = (field) => [...new Set(samples.flatMap((s) => Object.keys(s[field])))];
summary.byKind = summarize(keysOf("byKind"), (s, k) => s.byKind[k] || 0);
const markNames = keysOf("marks");
summary.marks = summarize(markNames, (s, m) => s.marks[m] || null);

const paintedAll = samples.every((s) => s.painted);
const hoverReadyAll = samples.every((s) => s.hoverReady !== null);
const valid = paintedAll && hoverReadyAll;
let invalidReason = null;
if (!paintedAll) invalidReason = "map:allZipColour was missing in at least one run";
else if (!hoverReadyAll) invalidReason = "data:storeReady was missing in at least one run";

const result = {
  schemaVersion: SCHEMA_VERSION,
  label,
  url: target,
  gitSha: gitSha(),
  valid,
  invalidReason,
  conditions: {
    net: netName, cpu: cpuRate, viewport: `${vw}x${vh}`, runs, pinned: pin,
    // Only when set, so default runs still compare against older results.
    ...(renderer !== null && { channel: channel ?? null, headed, renderer }),
  },
  warnings: [
    !paintedAll && "map did not report full ZIP colour in at least one run",
    !hoverReadyAll && "hover did not become ready in at least one run",
    samples.some((s) => !s.pinnedViewApplied) && "view pinning did not apply — tile transfer may vary",
    !markNames.length &&
      "no performance.measure marks — build is uninstrumented (expected for historical builds)",
    skipScenarios && "--no-interaction: every scenario is null in this result",
    summary.sourceReloads?.max > 0 &&
      `map:sourceReload is ${summary.sourceReloads.max}, must be 0 — a data-driven paint ` +
      "value was rewritten and every loaded tile was re-parsed",
    summary.loafCount?.n === 0 &&
      "no Long Animation Frames — browser predates Chrome 123, LoAF columns are null",
    ...[...new Set(samples.flatMap((s) => s.notes || []))].map((n) => `scenario: ${n}`),
  ].filter(Boolean),
  summary,
  samples,
};

await mkdir(outDir, { recursive: true });
const out = join(outDir, `${label}.json`);
await writeFile(out, JSON.stringify(result, null, 2));

console.log();
for (const [label, key] of [["LCP", "lcp"], ...MAP_TIMINGS.map((k) => [k, k]), ["TBT", "tbt"]]) {
  const timing = summary[key];
  const fmt = MAP_TIMINGS.includes(key) ? formatMs : (v) => `${Math.round(v)} ms`;
  const p95 = MAP_TIMINGS.includes(key) ? formatMs(timing?.p95) : Math.round(timing.p95);
  console.log(`  ${label.padEnd(15)}${fmt(timing?.median)}   (p95 ${p95})`);
}
console.log(`  max long task  ${Math.round(summary.maxLongTask.median)} ms`);
console.log(`  transfer       ${(summary.transferTotal.median / 1048576).toFixed(2)} MB`);
console.log(`  gating bytes   ${summary.gatingBytes.median.toLocaleString("en-US")} B` +
            `${summary.gatingBytes.median === 0 ? "   ! nothing matched GATES_FIRST_COLOR" : ""}`);
console.log(`  (snapshot)     ${summary.gatingBytesLegacy.median.toLocaleString("en-US")} B` +
            ` — fetched, but no longer gates paint`);
if (summary.heapBytes) {
  const after = summary.heapBytesAfterInteraction?.median;
  console.log(`  JS heap        ${(summary.heapBytes.median / 1048576).toFixed(1)} MB` +
    (after ? `  ->  ${(after / 1048576).toFixed(1)} MB after interaction` : ""));
}
if (summary.metricSwitchMs) console.log(`  metric switch  ${Math.round(summary.metricSwitchMs.median)} ms`);
if (summary.sourceReloads) {
  console.log(`  source reloads ${summary.sourceReloads.max}` +
    `${summary.sourceReloads.max > 0 ? "   *** MUST BE 0" : "   (correct)"}`);
}
if (summary.featureStateWrites || summary.featureStateSkipped) {
  const w = summary.featureStateWrites?.median ?? null;
  const k = summary.featureStateSkipped?.median ?? null;
  console.log(`  feature state  ${w ?? "n/a"} written / ${k ?? "n/a"} skipped` +
    `${w === 0 && !k ? "   *** painter never ran" : ""}`);
}

const any = Object.values(summary.scenarios).some(Boolean);
if (any) {
  console.log("\n  interaction            ms   dropped   worst frame");
  for (const id of SCENARIO_IDS) {
    const r = summary.scenarios[id];
    if (!r?.durationMs) { console.log(`  ${id.padEnd(20)}    —`); continue; }
    console.log(
      `  ${id.padEnd(20)} ${String(Math.round(r.durationMs.median)).padStart(5)}` +
      `${String(r.dropped?.median ?? "—").padStart(10)}` +
      `${String(Math.round(r.longestFrameMs?.median ?? 0) || "—").padStart(14)} ms`
    );
  }
}
for (const w of result.warnings) console.log(`  ! ${w}`);
if (!valid) console.log(`
  *** INVALID: ${result.invalidReason}`);
console.log(`\n  -> ${out}\n`);
