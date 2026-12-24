import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  CHUNK, ChoroplethPainter, classOpacityExpression, classPaintExpression,
} from "../choropleth-painter";
import { PaintTableSource, ViewportClassSource, classify } from "../class-source";
import { CHOROPLETH_COLORS, CLASSES, NO_DATA_COLOR } from "../choropleth";
import { PaintTable } from "../paint-table";
import { ZipTable } from "../zip-table";
import { NULL_SENTINEL } from "../snapshot";
import { FakeMap } from "@/test/fake-map";

const zipAt = (i: number) => String(10_000 + i);
const series = (n: number, valueAt: (i: number) => number | null) =>
  Array.from({ length: n }, (_, i) => valueAt(i));
const paintTable = (bytes: Uint8Array<ArrayBuffer>) =>
  PaintTable.from(bytes.buffer, "test", CLASSES, CHOROPLETH_COLORS.length);

// Fixture-only boundaries work even for samples below CLASSES. Encode the production byte layout.
function sourceFor(values: readonly (number | null)[], tier = 3, includeMissing = true) {
  const sorted = values.filter((v): v is number => v !== null && v > 0).sort((a, b) => a - b);
  const breaks = sorted.length ? Array.from({ length: CLASSES - 1 }, (_, i) => {
    const index = (sorted.length - 1) * ((i + 1) / CLASSES);
    const low = Math.floor(index);
    return sorted[low] * (1 - (index - low)) + sorted[Math.ceil(index)] * (index - low);
  }) : [];
  const bytes = new Uint8Array(100_000);
  const zips = values.map((value, i) => {
    const zip = zipAt(i);
    if (value !== null) bytes[+zip] = (tier << 4) | (classify(value, breaks) + 1);
    return zip;
  });
  const table = paintTable(bytes);
  return { table, source: new PaintTableSource(table, breaks, includeMissing ? zips : table.zips()) };
}

function colorOf(map: FakeMap, zip: string) {
  const expr = classPaintExpression();
  const k = map.state.get(zip)?.k ?? -1;
  for (let i = 2; i < expr.length - 1; i += 2) {
    if (expr[i] === k) return expr[i + 1];
  }
  return expr[expr.length - 1];
}

describe("the paint expression is constant", () => {
  it("has one branch per class, a no-data fallback, and no reliability fade", () => {
    const expr = classPaintExpression();
    expect(expr[0]).toBe("match");
    expect(expr[expr.length - 1]).toBe(NO_DATA_COLOR);
    expect(expr).toHaveLength(2 + CHOROPLETH_COLORS.length * 2 + 1);
    expect(classPaintExpression()).toEqual(expr);
    expect(classOpacityExpression()).toBe(1);
    expect(classOpacityExpression()).toEqual(classOpacityExpression());
  });
});

describe("ChoroplethPainter", () => {
  let map: FakeMap;
  let painter: ChoroplethPainter;
  const klass = (zip: string) => map.state.get(zip)?.k;
  const writes = () => map.setFeatureState.mock.calls.length;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    map = new FakeMap();
    map.addSource("zips");
    map.addLayer({ id: "zips-fill" });
    map.isStyleLoaded.mockReturnValue(false);
    map.isSourceLoaded.mockReturnValue(false);
    painter = new ChoroplethPainter(map as never);
  });

  afterEach(() => {
    painter.dispose();
    vi.useRealTimers();
  });

  function paint(source: PaintTableSource, done?: () => void) {
    painter.schedule(source, done);
    vi.runAllTimers();
  }

  it("writes every ZIP before the style and tiles finish loading and never rewrites paint", () => {
    paint(sourceFor(series(50, i => 100_000 + i * 10_000)).source);
    expect(map.state.size).toBe(50);
    paint(sourceFor(Array(50).fill(null)).source);
    expect(map.paintWrites).not.toHaveBeenCalled();
  });

  it("marks the first coloured ZIP separately and completes after ZIP tiles render", () => {
    performance.clearMarks("map:firstZipColour");
    performance.clearMarks("map:allZipColour");
    const done = vi.fn();
    const values = [100, 100];
    paint(sourceFor(values).source, done);
    map.emit("sourcedata", { sourceId: "zips", isSourceLoaded: true, sourceDataType: "metadata" });
    map.emit("render");
    expect(done).not.toHaveBeenCalled();
    expect(performance.getEntriesByName("map:firstZipColour")).toHaveLength(0);
    expect(performance.getEntriesByName("map:allZipColour")).toHaveLength(0);

    paint(sourceFor(values).source, done);
    expect(writes()).toBe(2);
    map.emit("sourcedata", { sourceId: "zips", tile: { state: "loaded" } });
    map.queryRenderedFeatures.mockReturnValue([{ state: { k: 0 } }]);
    map.emit("render");
    expect(performance.getEntriesByName("map:firstZipColour")).toHaveLength(1);
    expect(done).not.toHaveBeenCalled();

    map.isSourceLoaded.mockImplementation(id => id === "zips");
    map.emit("sourcedata", { sourceId: "zips", isSourceLoaded: true });
    expect(done).not.toHaveBeenCalled();
    map.emit("render");
    map.emit("render");
    expect(done).toHaveBeenCalledOnce();
    expect(performance.getEntriesByName("map:allZipColour")).toHaveLength(1);
  });

  it("cancels the old completion when switching, and removes listeners on disposal", () => {
    const first = vi.fn();
    const second = vi.fn();
    paint(sourceFor([100, 100]).source, first);
    map.emit("render");
    expect(first).not.toHaveBeenCalled();
    map.isSourceLoaded.mockReturnValue(true);
    paint(sourceFor([120, 120]).source, second);
    expect(second).not.toHaveBeenCalled();
    map.emit("render");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    painter.dispose();
    expect(map.handlers.get("render")?.size).toBe(0);
    expect(map.handlers.get("sourcedata")?.size).toBe(0);
  });

  it("shows the new class when an offscreen ZIP comes back into view", () => {
    paint(sourceFor(series(40, i => 100_000 + i * 10_000)).source);
    expect(klass("10000")).toBe(0);
    const { source } = sourceFor(series(40, i => 1_000_000 - i * 10_000));
    paint(source);
    expect(klass("10000")).toBe(source.classOf("10000"));
    expect(klass("10000")).toBe(CLASSES - 1);
    expect(colorOf(map, "10000")).toBe(CHOROPLETH_COLORS[CLASSES - 1]);
  });

  it("clears ZIPs missing from the new metric before the snapshot arrives", () => {
    paint(sourceFor([300, 100, 200], 3, false).source);
    expect(klass("10000")).toBe(CLASSES - 1);
    const before = writes();
    const bytes = new Uint8Array(100_000);
    bytes[10000] = 1;
    const table = paintTable(bytes);
    const next = () => new PaintTableSource(table, undefined, table.zips());
    paint(next());
    expect(["10000", "10001", "10002"].map(klass)).toEqual([0, -1, -1]);
    expect(writes()).toBe(before + 3);
    paint(next());
    expect(writes()).toBe(before + 3);
  });

  it("restarts an aborted metric change from the first ZIP", () => {
    const n = CHUNK + 5_000;
    painter.schedule(sourceFor(series(n, i => 1000 + i)).source);
    vi.advanceTimersToNextFrame();
    expect(map.state.size).toBeLessThan(n);
    expect(map.state.size).toBeGreaterThan(0);
    const { source } = sourceFor(series(n, i => 2_000_000 - i));
    paint(source);
    expect(map.state.size).toBe(n);
    for (const zip of [source.zips[0], source.zips[n >> 1], source.zips[n - 1]]) {
      expect(klass(zip)).toBe(source.classOf(zip));
    }
  });

  it("skips unchanged class writes even when the reliability nibble changes", () => {
    const values = series(20, i => 100_000 + i * 10_000);
    paint(sourceFor(values, 0).source);
    const before = [klass("10000"), writes()];
    paint(sourceFor(values, 3).source);
    expect([klass("10000"), writes()]).toEqual(before);
    expect(map.state.get("10000")?.rel).toBeUndefined();
  });

  it("paints no-data ZIPs grey", () => {
    paint(sourceFor(series(10, i => i < 5 ? 100_000 * (i + 1) : null)).source);
    expect(klass("10009")).toBe(-1);
    expect(colorOf(map, "10009")).toBe(NO_DATA_COLOR);
  });
});

describe("class sources", () => {
  it("assigns valid classes, all breaks, and a distinct epoch to each source", () => {
    const values = series(500, i => 100_000 + i * 1000);
    const { source } = sourceFor(values);
    expect(source.breaks).toHaveLength(CLASSES - 1);
    expect(source.epoch).not.toBe(sourceFor(values).source.epoch);
    for (const zip of source.zips) {
      expect(source.classOf(zip)).toBeGreaterThanOrEqual(0);
      expect(source.classOf(zip)).toBeLessThan(CLASSES);
    }
  });

  it.each([[5, 0], [10, 1], [999, 3]])("classifies %i as %i", (value, expected) => {
    expect(classify(value, [10, 20, 30])).toBe(expected);
  });

  function viewport() {
    const values = series(100, i => 100_000 + i * 1000) as number[];
    const { table, source } = sourceFor(values);
    const store = ZipTable.from({
      format: "domapus-snapshot", version: 3, null_sentinel: NULL_SENTINEL,
      built_utc: "", period_start: null, period_end: null, frequency: "Rolling 3 Months",
      vintage: "", zhvi_month: null, classes: CLASSES, dicts: {}, scales: { zhvi: 1 },
      breaks: {}, classing: {}, f: ["zhvi"], z: [...source.zips],
    }, { zhvi: Int32Array.from(values).buffer });
    const visible = Int32Array.from({ length: 40 }, (_, i) => i);
    return { table, store, visible };
  }

  it("answers -1 outside its sample but keeps all ZIPs in the painting scope", () => {
    const { table, store, visible } = viewport();
    const src = new ViewportClassSource(store, table, "zhvi", visible, {
      scheme: "log_equal_p1_p99", break_gate: "all_reporting",
    });
    expect(src.classOf("10000")).toBeGreaterThanOrEqual(0);
    expect(src.classOf("10099")).toBe(-1);
    expect(src.zips).toHaveLength(100);
  });

  it.each([undefined, "headroom_v3"])("defers to the national table for scheme %s", scheme => {
    const { table, store, visible } = viewport();
    const national = [150_000, 200_000, 250_000, 300_000, 350_000, 400_000];
    const spec = scheme ? { scheme, breaks: national } : {};
    const src = new ViewportClassSource(store, table, "zhvi", visible, spec);
    for (const zip of store.zips) expect(src.classOf(zip)).toBe(table.classOf(zip));
    expect(src.breaks).toEqual(spec.breaks ?? []);
  });

  it.each([
    ["10001", 0x37, 6, 3],
    ["10002", 0x01, 0, 0],
    ["10003", 0, -1, -1],
    ["00501", 0x23, 2, 2],
  ])("decodes class and tier for ZIP %s with byte %i", (zip, byte, klass, tier) => {
    const bytes = new Uint8Array(100_000);
    bytes[+zip] = klass === -1 ? 0 : (tier << 4) | (klass + 1);
    const table = paintTable(bytes);
    expect(bytes[+zip]).toBe(byte);
    expect(table.classOf(zip)).toBe(klass);
    expect(table.reliabilityOf(zip)).toBe(tier);
  });

  it.each([
    [99_999, CLASSES, /99999 bytes/],
    [100_000, 12, /12 classes/],
  ])("rejects a paint table of %i bytes and %i classes", (size, classes, error) => {
    expect(() => PaintTable.from(new ArrayBuffer(size), "zhvi", classes, 7)).toThrow(error);
  });
});
