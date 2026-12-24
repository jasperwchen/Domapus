// Metric switches must avoid source reloads and tile refetch, and meet the CPU-scaled time budget.
import { chromium } from "playwright";

const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const cpu = Number(arg("--cpu")) || 1;
const channel = arg("--channel");
const URL = process.env.BENCH_URL
  ?? "http://localhost:4319/Domapus/?lat=39.5&lng=-98.35&zoom=4&metric=zhvi";
// Per unit of CPU throttle. Fill-only measured 447 ms median and a 0.3 s longest task at 4x.
const SWITCH_BUDGET_MS = 250 * cpu;
const LONG_TASK_BUDGET_MS = 250 * cpu;
const SWITCHES = 3;

const browser = await chromium.launch(channel ? { channel } : {});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
if (cpu > 1) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
}

let tiles = 0;
page.on("request", (r) => { if (/pmtiles/.test(r.url())) tiles++; });

await page.goto(URL, { waitUntil: "load" });
await page.waitForTimeout(cpu > 1 ? 20_000 : 12_000);

const tilesBefore = tiles;
const reloads = () => page.evaluate(() =>
  window.__domapusPerf?.counterValue("map:sourceReload") ?? null);
const reloadsBefore = await reloads();

await page.evaluate(() => {
  window.__longTasks = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__longTasks.push(e.duration);
  }).observe({ type: "longtask" });
});

for (let i = 0; i < SWITCHES; i++) {
  await page.locator("[role=combobox]").first().click();
  await page.locator("[role=option]").nth(i + 1).click();
  await page.waitForTimeout(cpu > 1 ? 8000 : 4000);
}

const reloadsAfter = await reloads();
const switches = await page.evaluate(() =>
  performance.getEntriesByName("map:metricSwitch").map((m) => Math.round(m.duration)));
const longestTask = await page.evaluate(() => Math.round(Math.max(0, ...window.__longTasks)));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

const result = {
  cpuThrottle: cpu,
  tileRequestsCausedBySwitch: tiles - tilesBefore,
  sourceReloadCounter: { before: reloadsBefore, after: reloadsAfter },
  metricSwitchMs: switches,
  medianSwitchMs: median(switches),
  longestTaskMs: longestTask,
  budgetMs: { switch: SWITCH_BUDGET_MS, longTask: LONG_TASK_BUDGET_MS },
};
console.log(JSON.stringify(result, null, 2));
await browser.close();

const checks = [
  [reloadsAfter !== 0,
    `map:sourceReload is ${reloadsAfter}, must be 0 — something wrote a ` +
    `data-driven paint value and paid for a full source reload`],
  [tiles - tilesBefore !== 0, `a metric switch caused ${tiles - tilesBefore} tile request(s), must be 0`],
  [switches.length !== SWITCHES,
    `recorded ${switches.length} map:metricSwitch measures for ${SWITCHES} switches`],
  [switches.length === SWITCHES && result.medianSwitchMs > SWITCH_BUDGET_MS,
    `median metric switch ${result.medianSwitchMs} ms, budget ${SWITCH_BUDGET_MS} ms. ` +
    `Look for a feature-state layer on the class source ("zips").`],
  [longestTask > LONG_TASK_BUDGET_MS,
    `longest task during the switches ${longestTask} ms, budget ${LONG_TASK_BUDGET_MS} ms`],
];
const failures = checks.filter(([failed]) => failed).map(([, message]) => message);
if (failures.length) {
  console.error("\nFAILED:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.error("\nOK: no source reload, no tile refetch, switch inside budget.");
