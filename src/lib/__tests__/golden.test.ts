// These fixtures are written by the Python pipeline; regenerate with scripts/make_golden.py --write.
import { describe, it, expect } from "vitest";
import paintGolden from "../../../tests/golden/paint_50.json";
import { snapshot as snap, snapshotStore } from "@/test/packed-snapshot";
import { PaintTable } from "../paint-table";
import { CHOROPLETH_COLORS } from "../choropleth";
import { classify } from "../class-source";

const paint = paintGolden as unknown as {
  classes: number;
  bytes: Record<string, Record<string, number>>;
};

const store = snapshotStore();

/** The fixture's sparse bytes, rehydrated into a full 100,000-byte table. */
function buildPaint(metric: string): PaintTable {
  const bytes = new Uint8Array(100_000);
  for (const [zip, b] of Object.entries(paint.bytes[metric])) bytes[+zip] = b;
  return PaintTable.from(bytes.buffer, metric, paint.classes, CHOROPLETH_COLORS.length);
}

// Wire name of each painted column, as `serialize.PAINTED_SHORT` maps it.
const PAINTED: Record<string, string> = {
  zhvi: "zhvi",
  median_sale_price: "msp",
  median_ppsf: "ppsf",
  homes_sold: "hs",
  active_listings: "al",
  median_dom: "dom",
  sold_above_list: "abv",
  months_of_supply: "mos",
};

describe("golden fixture: the Python encoder and the TypeScript reader agree", () => {
  it("decodes the snapshot without losing leading zeros", () => {
    const leading = snap.z.filter((z) => z.startsWith("0"));
    expect(leading.length).toBeGreaterThan(0);
    for (const zip of leading) {
      expect(zip).toHaveLength(5);
      expect(store.rowOf(zip)).toBeGreaterThanOrEqual(0);
    }
  });

  it.each([[0, 0], [snap.null_sentinel, null]])("decodes wire value %s as %s", (encoded, expected) => {
    const column = snap.d[snap.f.indexOf("dom")];
    const zips = snap.z.filter((_, row) => column[row] === encoded);
    expect(zips.length).toBeGreaterThan(0);
    for (const zip of zips) expect(store.value(zip, "dom")).toBe(expected);
  });

  it("applies every declared scale", () => {
    for (const name of snap.f) expect(snap.scales[name]).toBeDefined();
    // `mos` ships at x100; a missing scale would turn a plausible 3.4 months into 340.
    const j = snap.f.indexOf("mos");
    const row = snap.z.findIndex((_, i) => snap.d[j][i] !== snap.null_sentinel);
    if (row >= 0) {
      expect(store.valueAt("mos", row)).toBeCloseTo(snap.d[j][row] / 100, 6);
    }
  });

  it("CROSS-ARTIFACT: paint class and reliability match the snapshot", () => {
    let compared = 0;

    for (const [metric, wire] of Object.entries(PAINTED)) {
      const table = buildPaint(metric);
      const breaks = snap.breaks[wire];
      expect(breaks, `no breaks shipped for ${wire}`).toBeDefined();
      expect(breaks).toHaveLength(snap.classes - 1);

      for (const zip of snap.z) {
        const value = store.value(zip, wire);
        const fromPaint = table.classOf(zip);
        // The reliability nibble always describes the sale sample.
        if (fromPaint >= 0) {
          expect(table.reliabilityOf(zip), `${metric} ${zip}`).toBe(store.value(zip, "rel") ?? 0);
        }
        if (value === null) {
          expect(fromPaint, `${metric} ${zip}`).toBe(-1);
          continue;
        }
        expect(fromPaint, `${metric} ${zip}`).toBe(classify(value, breaks));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(100);
  });

  const MAX_LEGAL_BYTE = (3 << 4) | CHOROPLETH_COLORS.length;

  it(`never emits a byte above the legal maximum 0x${MAX_LEGAL_BYTE.toString(16)}`, () => {
    let seenMax = 0;
    for (const [metric, bytes] of Object.entries(paint.bytes)) {
      for (const [zip, b] of Object.entries(bytes)) {
        expect(b, `${metric} ${zip}`).toBeLessThanOrEqual(MAX_LEGAL_BYTE);
        expect(b & 0xc0, `${metric} ${zip}: bits 6-7 are reserved`).toBe(0);
        seenMax = Math.max(seenMax, b);
      }
    }
    expect(seenMax, "fixture no longer exercises the maximum legal byte")
      .toBe(MAX_LEGAL_BYTE);
  });

  it("reconstructs real polygon bounds that contain their own anchor", () => {
    // Int16 offsets would wrap for Alaska.
    let checked = 0;
    for (let row = 0; row < store.n; row++) {
      const b = store.boundsOf(row);
      if (!b) continue;
      const lng = store.valueAt("lng", row)!;
      const lat = store.valueAt("lat", row)!;
      expect(b.east).toBeGreaterThan(b.west);
      expect(b.north).toBeGreaterThan(b.south);
      expect(lng).toBeGreaterThanOrEqual(b.west);
      expect(lng).toBeLessThanOrEqual(b.east);
      expect(lat).toBeGreaterThanOrEqual(b.south);
      expect(lat).toBeLessThanOrEqual(b.north);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
