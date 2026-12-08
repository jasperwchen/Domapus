import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  CHUNK, ChoroplethPainter, classOpacityExpression, classPaintExpression,
} from "../choropleth-painter";
import { PaintTableSource, ViewportClassSource, classify } from "../class-source";
import { CHOROPLETH_COLORS, CLASSES, NO_DATA_COLOR } from "../choropleth";
import { PaintTable } from "../paint-table";
import { ZipTable } from "../zip-table";
import { NULL_SENTINEL } from "../snapshot";
import type { ZipData } from "@/components/dashboard/map/types";

// Plain equal-count cuts, local to this file on purpose.
//
// These tests are about the BYTE LAYOUT, so they need some monotone boundary
// list and do not care which scheme produced it. Production has no such helper
// any more — `fitBreaks` in `classing.ts` is scheme-aware and refuses a sample
// under CLASSES, and several fixtures here are deliberately smaller than that.
function quantileCuts(values: number[], n: number): number[] {
  const v = values.filter((x) => x > 0).sort((a, b) => a - b);
  if (v.length === 0) return [];
  const at = (p: number) => {
    const idx = (v.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return v[lo] * (1 - (idx - lo)) + v[hi] * (idx - lo);
  };
  return Array.from({ length: n - 1 }, (_, i) => at((i + 1) / n));
}

// Encodes a paint table exactly the way `pipeline/paint.py` does, so these tests
// exercise the SHIPPED byte layout rather than a stand-in:
//   byte = (reliability_tier << 4) | (class_index + 1),  0 = no data for this ZIP.
function encodePaint(values: Record<string, number | null>, tier = 3) {
  const present = Object.values(values).filter((v): v is number => v !== null);
  const breaks = quantileCuts(present, CLASSES);
  const bytes = new Uint8Array(100_000);
  for (const [zip, v] of Object.entries(values)) {
    if (v === null) continue;
    bytes[+zip] = (tier << 4) | (classify(v, breaks) + 1);
  }
  return {
    table: PaintTable.from(bytes.buffer, "test", CLASSES, CHOROPLETH_COLORS.length),
    breaks,
  };
}

/** A `PaintTableSource` over `data`, the way the app builds one after a fetch. */
function sourceFor(data: Record<string, ZipData>, metric: keyof ZipData) {
  const values: Record<string, number | null> = {};
  for (const [zip, row] of Object.entries(data)) {
    const v = row[metric];
    values[zip] = typeof v === "number" ? v : null;
  }
  const { table, breaks } = encodePaint(values);
  return new PaintTableSource(table, breaks, Object.keys(data));
}

/** A minimal single-column `ZipTable`, for the viewport-scale tests. */
function storeFor(zips: string[], values: (number | null)[], scale = 1): ZipTable {
  const header = {
    format: "domapus-snapshot" as const, version: 3, null_sentinel: NULL_SENTINEL,
    built_utc: "", period_start: null, period_end: null, frequency: "Rolling 3 Months",
    vintage: "", zhvi_month: null, classes: CLASSES,
    dicts: {}, scales: { zhvi: scale }, breaks: {}, classing: {},
    f: ["zhvi"], z: zips,
  };
  const col = new Int32Array(values.map((v) => (v === null ? NULL_SENTINEL : v * scale)));
  return ZipTable.from(header, { zhvi: col.buffer });
}

// A MapLibre stand-in that behaves like the real thing in the two ways this
// test depends on: feature-state accumulates per feature id, and it is re-applied
// to tiles that load or are revived from the out-of-view cache. Both are what
// makes pan-away/pan-back correct under full-set writes and broken under scoped
// ones (tile_manager.ts calls SourceFeatureState.initializeTileState in each case).
function fakeMap() {
  const state = new Map<string, Record<string, unknown>>();
  const paintWrites: Array<[string, string, unknown]> = [];
  const events = new Map<string, Set<(payload?: unknown) => void>>();
  let featureStateWrites = 0;
  return {
    state,
    paintWrites,
    events,
    on(event: string, fn: (payload?: unknown) => void) {
      if (!events.has(event)) events.set(event, new Set());
      events.get(event)!.add(fn);
    },
    off: (event: string, fn: (payload?: unknown) => void) => events.get(event)?.delete(fn),
    emit: (event: string, payload?: unknown) => [...(events.get(event) ?? [])].forEach(fn => fn(payload)),
    triggerRepaint: vi.fn(),
    get featureStateWrites() { return featureStateWrites; },
    getLayer: () => ({}),
    getSource: () => ({}),
    isStyleLoaded: () => false,
    isSourceLoaded: vi.fn<(id: string) => boolean>().mockReturnValue(false),
    queryRenderedFeatures: vi.fn(() => [] as Array<{ state: { k: number } }>),
    getZoom: () => 4,
    setFeatureState: (
      target: { id: string }, value: Record<string, unknown>,
    ) => {
      featureStateWrites++;
      state.set(target.id, { ...(state.get(target.id) ?? {}), ...value });
    },
    setPaintProperty: (layer: string, prop: string, value: unknown) => {
      paintWrites.push([layer, prop, value]);
    },
    /** What the fill layer would evaluate to for one ZIP, given the constant
     *  `match` expression. This is the colour the user actually sees. */
    colorOf(zip: string): string {
      const expr = classPaintExpression();
      const k = (state.get(zip)?.k as number) ?? -1;
      for (let i = 2; i < expr.length - 1; i += 2) {
        if (expr[i] === k) return expr[i + 1] as string;
      }
      return expr[expr.length - 1] as string;
    },
  };
}

function makeData(n: number, valueFor: (i: number) => Partial<ZipData>) {
  const out: Record<string, ZipData> = {};
  for (let i = 0; i < n; i++) {
    const zip = String(10_000 + i).padStart(5, "0");
    out[zip] = { zipCode: zip, ...valueFor(i) } as ZipData;
  }
  return out;
}

// A faithful-enough rAF: callbacks queue and are drained on demand. Running them
// synchronously inside requestAnimationFrame would be wrong for the abort test —
// the painter guards on "a frame is already pending", so a stub that registers a
// frame it never runs would wedge it in a way a real browser never does.
let pending: FrameRequestCallback[] = [];
function drain(maxFrames = 100) {
  let n = 0;
  while (pending.length && n++ < maxFrames) {
    const batch = pending;
    pending = [];
    for (const cb of batch) cb(0);
  }
}

beforeEach(() => {
  pending = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    pending.push(cb);
    return pending.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

describe("the paint expression is constant", () => {
  it("has one branch per class plus a no-data fallback", () => {
    const expr = classPaintExpression();
    expect(expr[0]).toBe("match");
    expect(expr[expr.length - 1]).toBe(NO_DATA_COLOR);
    expect(expr).toHaveLength(2 + CHOROPLETH_COLORS.length * 2 + 1);
  });

  it("does not depend on the metric, the data, or the viewport", () => {
    // If this is ever false, something has to call setPaintProperty on a
    // data-driven value again, and every loaded tile is re-parsed and
    // re-uploaded on every metric change. That was 3375 ms per switch.
    expect(classPaintExpression()).toEqual(classPaintExpression());
    expect(classOpacityExpression()).toEqual(classOpacityExpression());
  });

  it("paints at full opacity, because opacity is not a reliability channel", () => {
    // Reliability used to drive fill-opacity: tier 0 at 0.38, the rest at 0.8.
    // On a ramp whose meaning is lightness that is the same perceptual channel
    // used twice — measured at up to 3.90 class steps of lightness error on the
    // darkest class, biased against rural ZIPs because reliability tracks sales
    // volume. Any value below 1 here reintroduces that.
    expect(classOpacityExpression()).toBe(1);
  });
});

describe("ChoroplethPainter", () => {
  it("writes every ZIP before the style and tiles finish loading", () => {
    const data = makeData(50, (i) => ({ zhvi: 100_000 + i * 10_000 }));
    const map = fakeMap();
    new ChoroplethPainter(map as never).schedule(sourceFor(data, "zhvi"));
    drain();
    expect(map.state.size).toBe(50);
  });

  it("marks the first coloured ZIP separately and reports completion after ZIP tiles render", () => {
    performance.clearMarks("map:firstZipColour");
    performance.clearMarks("map:allZipColour");
    const map = fakeMap();
    const painter = new ChoroplethPainter(map as never);
    const onPainted = vi.fn();
    const data = makeData(2, () => ({ zhvi: 100 }));
    painter.schedule(sourceFor(data, "zhvi"), onPainted);
    drain();
    map.emit("sourcedata", { sourceId: "zips", isSourceLoaded: true, sourceDataType: "metadata" });
    map.emit("render");
    expect(onPainted).not.toHaveBeenCalled();
    expect(performance.getEntriesByName("map:firstZipColour")).toHaveLength(0);
    expect(performance.getEntriesByName("map:allZipColour")).toHaveLength(0);

    painter.schedule(sourceFor(data, "zhvi"), onPainted);
    drain();
    expect(map.featureStateWrites).toBe(2);
    map.emit("sourcedata", { sourceId: "zips", tile: { state: "loaded" } });
    map.queryRenderedFeatures.mockReturnValue([{ state: { k: 0 } }]);
    map.emit("render");
    expect(performance.getEntriesByName("map:firstZipColour")).toHaveLength(1);
    expect(onPainted).not.toHaveBeenCalled();

    map.isSourceLoaded.mockImplementation((id) => id === "zips");
    map.emit("sourcedata", { sourceId: "zips", isSourceLoaded: true });
    expect(onPainted).not.toHaveBeenCalled();
    map.emit("render");
    map.emit("render");
    expect(onPainted).toHaveBeenCalledOnce();
    expect(performance.getEntriesByName("map:allZipColour")).toHaveLength(1);
  });

  it("finishes a switch on the next render with loaded ZIP tiles and cancels the previous switch", () => {
    const map = fakeMap();
    const painter = new ChoroplethPainter(map as never);
    const first = vi.fn();
    const second = vi.fn();
    const data = makeData(2, () => ({ zhvi: 100, median_sale_price: 120 }));
    painter.schedule(sourceFor(data, "zhvi"), first);
    drain();
    map.emit("render");
    expect(first).not.toHaveBeenCalled();
    map.isSourceLoaded.mockReturnValue(true);
    painter.schedule(sourceFor(data, "median_sale_price"), second);
    drain();
    expect(second).not.toHaveBeenCalled();
    map.emit("render");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    painter.dispose();
    expect(map.events.get("render")?.size).toBe(0);
    expect(map.events.get("sourcedata")?.size).toBe(0);
  });

  it("never rewrites a paint property", () => {
    const data = makeData(50, (i) => ({ zhvi: 100_000 + i * 10_000 }));
    const map = fakeMap();
    const painter = new ChoroplethPainter(map as never);
    painter.schedule(sourceFor(data, "zhvi"));
    drain();
    painter.schedule(sourceFor(data, "median_sale_price"));
    drain();
    // The regression tripwire. Any write here is a full source reload.
    expect(map.paintWrites).toHaveLength(0);
  });

  it("shows the correct class after switch, pan away, pan back", () => {
    // The failure this guards against: under writes scoped to what is on
    // screen, a metric change leaves stale feature-state for every off-screen
    // ZIP, so panning back silently shows the PREVIOUS metric's colours.
    const data = makeData(40, (i) => ({
      zhvi: 100_000 + i * 10_000,
      median_sale_price: 1_000_000 - i * 10_000, // deliberately inverted
    }));
    const map = fakeMap();
    const painter = new ChoroplethPainter(map as never);

    painter.schedule(sourceFor(data, "zhvi"));
    drain();
    const offscreen = "10000"; // lowest zhvi, so the lowest class
    expect(map.state.get(offscreen)!.k).toBe(0);

    // Switch metric while that ZIP is off screen.
    const swapped = sourceFor(data, "median_sale_price");
    painter.schedule(swapped);
    drain();

    // Pan back: MapLibre re-applies the accumulated feature-state to the revived
    // tile, so what it shows is whatever is in `state` now.
    expect(map.state.get(offscreen)!.k).toBe(swapped.classOf(offscreen));
    expect(map.state.get(offscreen)!.k).toBe(CLASSES - 1); // highest sale price
    expect(map.colorOf(offscreen)).toBe(CHOROPLETH_COLORS[CLASSES - 1]);
  });

  it("clears ZIPs missing from the new metric before the snapshot arrives", () => {
    const first = encodePaint({ "10000": 300, "10001": 100, "10002": 200 });
    const bytes = new Uint8Array(100_000);
    bytes[10000] = 1;
    const next = PaintTable.from(bytes.buffer, "median_sale_price", CLASSES, CHOROPLETH_COLORS.length);
    const nextSource = () => new PaintTableSource(next, undefined, next.zips());
    const map = fakeMap();
    const painter = new ChoroplethPainter(map as never);

    painter.schedule(new PaintTableSource(first.table, first.breaks, first.table.zips()));
    drain();
    expect(map.state.get("10000")?.k).toBe(CLASSES - 1);
    const writesBefore = map.featureStateWrites;

    painter.schedule(nextSource());
    drain();
    expect(map.state.get("10000")?.k).toBe(0);
    expect(map.state.get("10001")?.k).toBe(-1);
    expect(map.state.get("10002")?.k).toBe(-1);
    expect(map.featureStateWrites).toBe(writesBefore + 3);

    painter.schedule(nextSource());
    drain();
    expect(map.featureStateWrites).toBe(writesBefore + 3);
  });

  it("an aborted metric change never leaves half the old classing applied", () => {
    // Sized off CHUNK so the test keeps exercising the abort path if the frame
    // budget is retuned. Below CHUNK the first frame finishes and there is no
    // partial state to abort.
    const N = CHUNK + 5_000;
    const data = makeData(N, (i) => ({ zhvi: 1000 + i, median_sale_price: 2_000_000 - i }));
    const map = fakeMap();
    const painter = new ChoroplethPainter(map as never);

    // One frame only, so the first epoch is deliberately left half applied.
    painter.schedule(sourceFor(data, "zhvi"));
    drain(1);
    expect(map.state.size).toBeLessThan(N);
    expect(map.state.size).toBeGreaterThan(0);

    // The metric changes while that partial write is still in flight.
    const next = sourceFor(data, "median_sale_price");
    painter.schedule(next);
    drain();

    // A new epoch restarts the cursor at 0, so no ZIP keeps the old classing.
    expect(map.state.size).toBe(N);
    for (const zip of [next.zips[0], next.zips[N >> 1], next.zips[N - 1]]) {
      expect(map.state.get(zip)!.k).toBe(next.classOf(zip));
    }
  });

  it("skips the feature-state write when the class is unchanged", () => {
    // Fade no longer reads feature-state.rel, so the cache keys on class alone.
    // Same values under two tables with different reliability nibbles must not
    // force a rewrite.
    const data = makeData(20, (i) => ({ zhvi: 100_000 + i * 10_000 }));
    const map = fakeMap();
    const painter = new ChoroplethPainter(map as never);

    const values = Object.fromEntries(
      Object.entries(data).map(([zip, r]) => [zip, r.zhvi as number]),
    );
    const low = encodePaint(values, 0);
    const high = encodePaint(values, 3);
    const zips = Object.keys(data);

    painter.schedule(new PaintTableSource(low.table, low.breaks, zips));
    drain();
    const classBefore = map.state.get(zips[0])!.k;
    const writesBefore = map.featureStateWrites;

    painter.schedule(new PaintTableSource(high.table, high.breaks, zips));
    drain();
    expect(map.state.get(zips[0])!.k).toBe(classBefore);
    expect(map.state.get(zips[0])!.rel).toBeUndefined();
    expect(map.featureStateWrites).toBe(writesBefore);
  });

  it("paints no-data ZIPs grey rather than transparent", () => {
    const data = makeData(10, (i) => (i < 5 ? { zhvi: 100_000 * (i + 1) } : { zhvi: null }));
    const map = fakeMap();
    new ChoroplethPainter(map as never).schedule(sourceFor(data, "zhvi"));
    drain();
    expect(map.state.get("10009")!.k).toBe(-1);
    expect(map.colorOf("10009")).toBe(NO_DATA_COLOR);
  });
});

describe("class sources", () => {
  it("produce CLASSES - 1 breaks", () => {
    const data = makeData(500, (i) => ({ zhvi: 100_000 + i * 1000 }));
    expect(sourceFor(data, "zhvi").breaks).toHaveLength(CLASSES - 1);
  });

  it("assign every class index in range", () => {
    const data = makeData(500, (i) => ({ zhvi: 100_000 + i * 1000 }));
    const src = sourceFor(data, "zhvi");
    for (const zip of src.zips) {
      const k = src.classOf(zip);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(CLASSES);
    }
  });

  it("give each source a distinct epoch, so a redraw is never skipped", () => {
    const data = makeData(10, (i) => ({ zhvi: 1000 + i }));
    const a = sourceFor(data, "zhvi");
    const b = sourceFor(data, "zhvi");
    expect(a.epoch).not.toBe(b.epoch);
  });

  it("classify() puts values below the first break in class 0 and above the last in K-1", () => {
    const breaks = [10, 20, 30];
    expect(classify(5, breaks)).toBe(0);
    expect(classify(10, breaks)).toBe(1);
    expect(classify(999, breaks)).toBe(3);
  });

  it("ViewportClassSource answers -1 outside its sample", () => {
    // Correct rather than a gap: a ZIP outside the viewport has no place on a
    // viewport-derived scale, and the painter still writes the full set so
    // nothing keeps a stale colour.
    const zips = Array.from({ length: 100 }, (_, i) => String(10_000 + i));
    const store = storeFor(zips, zips.map((_, i) => 100_000 + i * 1000));
    const { table } = encodePaint(
      Object.fromEntries(zips.map((z, i) => [z, 100_000 + i * 1000])),
    );
    const visibleRows = new Int32Array(Array.from({ length: 40 }, (_, i) => i));

    const src = new ViewportClassSource(store, table, "zhvi", visibleRows, {
      scheme: "log_equal_p1_p99", break_gate: "all_reporting",
    });
    expect(src.classOf(zips[0])).toBeGreaterThanOrEqual(0);
    expect(src.classOf("10099")).toBe(-1);
    expect(src.zips).toHaveLength(100);
  });

  it("ViewportClassSource defers to the national table when it cannot cut", () => {
    // A viewport cut that is not honest — no scheme, a scheme this build does
    // not know, or a sample too thin — must leave the fixed scale in place. The
    // failure mode it replaces was a blank map: every ZIP answering -1.
    const zips = Array.from({ length: 100 }, (_, i) => String(10_000 + i));
    const store = storeFor(zips, zips.map((_, i) => 100_000 + i * 1000));
    const { table } = encodePaint(
      Object.fromEntries(zips.map((z, i) => [z, 100_000 + i * 1000])),
    );
    const visibleRows = new Int32Array(Array.from({ length: 40 }, (_, i) => i));
    const national = [150_000, 200_000, 250_000, 300_000, 350_000, 400_000];

    for (const spec of [{}, { scheme: "headroom_v3", breaks: national }]) {
      const src = new ViewportClassSource(store, table, "zhvi", visibleRows, spec);
      for (const zip of zips) expect(src.classOf(zip)).toBe(table.classOf(zip));
    }
    expect(
      new ViewportClassSource(store, table, "zhvi", visibleRows,
        { scheme: "headroom_v3", breaks: national }).breaks,
    ).toEqual(national);
  });

  it("PaintTableSource reads the class and tier out of one byte", () => {
    // The layout contract, asserted from the client side. The pipeline asserts
    // the same thing from the other side, against the same bytes.
    const bytes = new Uint8Array(100_000);
    bytes[10001] = (3 << 4) | 7;   // tier 3, class 6 — the legal maximum, 0x37
    bytes[10002] = (0 << 4) | 1;   // tier 0, class 0
    bytes[10003] = 0;              // no data
    const table = PaintTable.from(bytes.buffer, "zhvi", CLASSES, CHOROPLETH_COLORS.length);

    expect(bytes[10001]).toBe(0x37);
    expect(table.classOf("10001")).toBe(6);
    expect(table.reliabilityOf("10001")).toBe(3);
    expect(table.classOf("10002")).toBe(0);
    expect(table.reliabilityOf("10002")).toBe(0);
    expect(table.classOf("10003")).toBe(-1);
    expect(table.reliabilityOf("10003")).toBe(-1);
    // Leading zeros survive: the ZIP is parsed as a base-10 integer index.
    bytes[501] = (2 << 4) | 3;
    expect(table.classOf("00501")).toBe(2);
    expect(table.reliabilityOf("00501")).toBe(2);
  });

  it("PaintTable refuses to construct rather than painting a lie", () => {
    expect(() => PaintTable.from(new ArrayBuffer(99_999), "zhvi", CLASSES, 7))
      .toThrow(/99999 bytes/);
    expect(() => PaintTable.from(new ArrayBuffer(100_000), "zhvi", 12, 7))
      .toThrow(/12 classes/);
  });
});
