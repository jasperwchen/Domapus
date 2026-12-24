// Bump for changes to METRIC_KEYS, SCENARIO_IDS or their meanings. Missing version means 1.
export const SCHEMA_VERSION = 2;

// Unsupported scenarios keep their keys with null measurements.
export const SCENARIO_IDS = [
  "pan.z4", "pan.z7", "pan.z10",
  "zoom.in", "zoom.out",
  "hover.sweep",
  "click.sidebar",
  "metric.cycle",
  "search.flyTo",
  "toggle.autoScale",
  "toggle.outliers",
];

const FRAME_KEYS = ["frames", "dropped", "longestFrameMs", "p95FrameMs"];
const EMPTY = {
  durationMs: null, ...Object.fromEntries(FRAME_KEYS.map((key) => [key, null])),
  loafCount: null, loafBlockingMs: null,
};

/** Run `fn` with frame recording on, and return its timing envelope. */
async function timed(page, fn) {
  const loafBefore = await page.evaluate(() => window.__bench.loafs.length);
  await page.evaluate(() => window.__benchFrames.start());
  const t0 = Date.now();
  await fn();
  const durationMs = Date.now() - t0;
  const frames = await page.evaluate(() => window.__benchFrames.stop());
  const loaf = await page.evaluate((n) => {
    const rest = window.__bench.loafs.slice(n);
    return window.__bench.loafSupported
      ? { count: rest.length, blocking: rest.reduce((s, l) => s + l.blocking, 0) }
      : { count: null, blocking: null };
  }, loafBefore);
  return {
    durationMs,
    ...Object.fromEntries(FRAME_KEYS.map((key) => [key, frames?.[key] ?? null])),
    loafCount: loaf.count,
    loafBlockingMs: loaf.blocking,
  };
}

/** Settle: two animation frames, then let any moveend work finish. */
const settle = (page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(
    () => setTimeout(r, 400)))));

/** Drag the map canvas by (dx, dy) in a straight line, in steps, so the browser
 *  produces real intermediate pointer events rather than one teleport. */
async function drag(page, dx, dy, steps = 20) {
  const box = await page.locator("canvas.maplibregl-canvas").first().boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(cx + (dx * i) / steps, cy + (dy * i) / steps);
  }
  await page.mouse.up();
}

// Block bodies prevent Playwright serializing MapLibre methods' returned Map (over 512 MB).
async function setZoom(page, zoom) {
  await page.evaluate((z) => { window.__map?.jumpTo({ zoom: z }); }, zoom);
  await settle(page);
}

// Record unsupported/failed scenarios as null measurements with a note.
export async function runScenarios(page, { onNote }) {
  const out = Object.fromEntries(SCENARIO_IDS.map((id) => [id, { ...EMPTY }]));
  const note = (m) => onNote?.(m);

  const canvas = page.locator("canvas.maplibregl-canvas").first();
  if (!(await canvas.count())) {
    note("no MapLibre canvas — interaction suite skipped entirely");
    return out;
  }

  const attempt = async (id, fn) => {
    try {
      await fn();
    } catch (e) {
      note(`${id}: ${e.message}`);
    }
  };
  const measure = async (id, fn) => {
    out[id] = await timed(page, fn);
  };

  // Loaded tiles and moveend cost vary with zoom.
  for (const zoom of [4, 7, 10]) {
    const id = `pan.z${zoom}`;
    await attempt(id, async () => {
      await setZoom(page, zoom);
      await measure(id, async () => {
        await drag(page, -300, -180);
        await settle(page);
      });
    });
  }
  await attempt("zoom", async () => {
    await setZoom(page, 5);
    for (const [id, zoom] of [["zoom.in", 8], ["zoom.out", 5]]) {
      await measure(id, async () => {
        await page.evaluate((z) => { window.__map?.zoomTo(z, { duration: 800 }); }, zoom);
        await page.waitForTimeout(1200);
        await settle(page);
      });
    }
  });
  await attempt("hover.sweep", async () => {
    await setZoom(page, 6);
    const box = await canvas.boundingBox();
    await measure("hover.sweep", async () => {
      const y = box.y + box.height / 2;
      for (let i = 0; i <= 200; i++) {
        await page.mouse.move(box.x + 40 + (i * (box.width - 80)) / 200, y);
      }
      await settle(page);
    });
  });
  await attempt("click.sidebar", async () => {
    const box = await canvas.boundingBox();
    await measure("click.sidebar", async () => {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      // Allow history to arrive, including ZIPs that legitimately have none.
      await page.waitForTimeout(2500);
    });
  });
  await attempt("metric.cycle", async () => {
    const combo = page.locator("[role=combobox]").first();
    if (!(await combo.count())) return note("metric.cycle: no combobox in this build");
    await measure("metric.cycle", async () => {
      await combo.click({ timeout: 5000 });
      const n = await page.locator("[role=option]").count();
      await page.keyboard.press("Escape");
      for (let i = 0; i < n; i++) {
        await combo.click({ timeout: 5000 });
        await page.locator("[role=option]").nth(i).click({ timeout: 5000 });
        await settle(page);
      }
    });
    out["metric.cycle"].switches = await page.evaluate(
      () => performance.getEntriesByName("map:metricSwitch").length || null,
    );
  });
  await attempt("search.flyTo", async () => {
    const search = page.locator('input[type="text"], input[type="search"]').first();
    if (!(await search.count())) return note("search.flyTo: no search input in this build");
    await measure("search.flyTo", async () => {
      await search.fill("90210");
      await search.press("Enter");
      await page.waitForTimeout(2200);
    });
  });
  // Auto-scale does expensive moveend work; the outlier toggle should be cheap.
  for (const [id, selector] of [
    ["toggle.autoScale", "#legend-auto-scale"],
    ["toggle.outliers", "#legend-outliers"],
  ]) {
    await attempt(id, async () => {
      const el = page.locator(selector);
      if (!(await el.count())) return note(`${id}: control not present`);
      await measure(id, async () => {
        await el.click({ force: true });
        await settle(page);
        await drag(page, -150, -90);
        await settle(page);
        await el.click({ force: true });
        await settle(page);
      });
    });
  }
  return out;
}
