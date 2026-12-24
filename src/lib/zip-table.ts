// The snapshot as one Int32Array per column. `materialize(row)` builds a single `ZipData`
// on demand, so consumers keep their types without 33k objects at load.

import type { ZipData } from "@/components/dashboard/map/types";
import { NULL_SENTINEL, ZIP_SPACE, type SnapshotHeader, type SnapshotPackHeader } from "./snapshot.ts";
import { PACK_COLUMNS } from "./snapshot-packs.ts";
import { mark, measure } from "./perf.ts";

/** Widest plausible ZCTA bounding box, in degrees. See `ZipTable.checkBounds`. */
export const MAX_BBOX_SPAN_DEG = 10;

// The order of the levels and their YoY companions matches serialize.COLUMNS.
const LEVEL_FIELDS = {
  msp: "median_sale_price",
  ppsf: "median_ppsf",
  hs: "homes_sold",
  al: "active_listings",
  dom: "median_dom",
  abv: "sold_above_list",
  mos: "months_of_supply",
  mlp: "median_list_price",
  lppsf: "median_list_ppsf",
  ps: "pending_sales",
  nl: "new_listings",
  inv: "inventory",
  s2l: "avg_sale_to_list_ratio",
  om2: "off_market_in_two_weeks",
} as const;

const YOY_WIRE: Record<string, string> = { dom: "dom_yoy_d", mos: "mos_yoy_m" };
const FIELD_OF: Record<string, keyof ZipData> = {
  st: "state",
  ci: "city",
  co: "county",
  me: "metro",
  lat: "latitude",
  lng: "longitude",
  ...LEVEL_FIELDS,
  ...Object.fromEntries(Object.entries(LEVEL_FIELDS).map(([wire, field]) => [
    YOY_WIRE[wire] ?? `${wire}_yoy`, `${field}_yoy` as const,
  ])),
};

/** The wire name for a `ZipData` field, for callers that think in metric keys. */
export const WIRE_OF: Record<string, string> = Object.fromEntries(
  Object.entries(FIELD_OF).map(([wire, field]) => [field, wire]),
);

interface Column {
  values: Int32Array;
  scale: number;
  dict?: string[];
}

export class ZipTable {
  readonly n: number;
  readonly zips: readonly string[];
  readonly header: SnapshotHeader;

  private readonly cols: Map<string, Column>;
  private readonly sentinel: number;
  /** Perfect hash: the ZIP number IS the index. -1 where no such ZIP. */
  private readonly rowByZip: Int32Array;
  private recordCache: Record<string, ZipData> | null = null;
  // Cache validated bw, bs, be, bn columns directly for the viewport loop.
  private readonly bbox: [Column, Column, Column, Column] | null;
  private anchorCache: { lng: Float64Array; lat: Float64Array } | null = null;

  private constructor(
    header: SnapshotHeader, buffers: Record<string, ArrayBuffer>,
    pack?: { core: ZipTable; header: SnapshotPackHeader },
  ) {
    const core = pack?.core;
    this.n = header.z.length;
    this.zips = header.z;
    this.sentinel = header.null_sentinel ?? NULL_SENTINEL;
    this.cols = new Map(core?.cols);
    const added = pack ? pack.header.f.filter(name => !this.cols.has(name)) : header.f;
    const dicts = pack ? { ...header.dicts } : header.dicts;
    const scales = pack ? { ...header.scales } : header.scales;
    if (pack) for (const name of added) {
      if (pack.header.dicts[name]) dicts[name] = pack.header.dicts[name];
      if (pack.header.scales[name] != null) scales[name] = pack.header.scales[name];
    }
    const strings = new Map(Object.entries(dicts));
    const factors = new Map(Object.entries(scales));
    for (const name of added) {
      const buf = buffers[name];
      if (!buf) throw new Error(`snapshot: no buffer for column ${name}`);
      const values = new Int32Array(buf);
      if (values.length !== this.n) {
        throw new Error(`snapshot: column ${name} has ${values.length} values for ${this.n} ZIPs`);
      }
      this.cols.set(name, { values, scale: factors.get(name) ?? 1, dict: strings.get(name) });
    }
    this.header = pack ? { ...header, f: [...this.cols.keys()], dicts, scales } : header;
    this.rowByZip = core?.rowByZip ?? new Int32Array(ZIP_SPACE).fill(-1);
    if (!core) for (let row = 0; row < this.n; row++) this.rowByZip[+header.z[row]] = row;
    this.bbox = core ? core.bbox : this.checkBounds();
    if (core?.hasColumn("lat") && core.hasColumn("lng")) this.anchorCache = core.anchorCache;
  }

  static from(header: SnapshotHeader, buffers: Record<string, ArrayBuffer>): ZipTable {
    mark("store:construct:start");
    const table = new ZipTable(header, buffers);
    measure("store:construct", "store:construct:start", { zips: table.n, columns: header.f.length });
    return table;
  }

  merge(header: SnapshotPackHeader, buffers: Record<string, ArrayBuffer>): ZipTable {
    if (header.release_id !== this.header.release_id) throw new Error("Snapshot pack release does not match core");
    if (header.n !== this.n || header.version !== this.header.version || header.null_sentinel !== this.sentinel) {
      throw new Error("Snapshot pack layout does not match core");
    }
    return new ZipTable(this.header, buffers, { core: this, header });
  }

  hasColumn(name: string): boolean {
    return this.cols.has(name);
  }

  hasMetricPack(metric: string): boolean {
    const columns = PACK_COLUMNS[metric];
    return Array.isArray(columns) && columns.every(name => this.hasColumn(name));
  }

  /** O(1): the ZIP number is the index (faster than a Map or binary search, measured). */
  rowOf(zip: string | number): number {
    const k = +zip;
    return Number.isInteger(k) && k >= 0 && k < ZIP_SPACE ? this.rowByZip[k] : -1;
  }

  has(zip: string): boolean {
    return this.rowOf(zip) >= 0;
  }

  /** Descaled value, or null. `name` is the WIRE name. */
  valueAt(name: string, row: number): number | null {
    const column = this.cols.get(name);
    if (!column || row < 0) return null;
    return this.numberAt(column, row);
  }

  private numberAt({ values, scale }: Column, row: number): number | null {
    const value = values[row];
    if (value === this.sentinel) return null;
    return scale === 1 ? value : value / scale;
  }

  stringAt(name: string, row: number): string | null {
    const column = this.cols.get(name);
    if (!column || row < 0) return null;
    return this.textAt(column, row);
  }

  private textAt({ values, dict }: Column, row: number): string | null {
    const code = values[row];
    return !dict || code < 0 || code >= dict.length ? null : dict[code];
  }

  /** Descaled value by ZIP and wire name. Convenience for one-off reads. */
  value(zip: string, name: string): number | null {
    return this.valueAt(name, this.rowOf(zip));
  }

  /** Absolute polygon bounds in degrees (the wire carries offsets from the anchor),
   *  or null. Null for every ZIP when `checkBounds` failed. */
  boundsOf(row: number): { west: number; south: number; east: number; north: number } | null {
    if (!this.bbox || row < 0) return null;
    const [{ values: bw, scale: sBw }, { values: bs, scale: sBs },
      { values: be, scale: sBe }, { values: bn, scale: sBn }] = this.bbox;
    const S = this.sentinel;
    const { lng, lat } = this.anchors();
    const x = lng[row];
    const y = lat[row];
    if (Number.isNaN(x) || Number.isNaN(y) || bw[row] === S || bs[row] === S || be[row] === S || bn[row] === S) {
      return null;
    }
    return { west: x + bw[row] / sBw, south: y + bs[row] / sBs, east: x + be[row] / sBe, north: y + bn[row] / sBn };
  }

  /** Anchor point per row in degrees, NaN where absent. Descaled once for per-row loops. */
  anchors(): { lng: Float64Array; lat: Float64Array } {
    if (!this.anchorCache) {
      const decode = (name: string) => {
        const column = this.cols.get(name);
        const values = new Float64Array(this.n);
        for (let row = 0; row < this.n; row++) values[row] = column ? this.numberAt(column, row) ?? NaN : NaN;
        return values;
      };
      this.anchorCache = { lng: decode("lng"), lat: decode("lat") };
    }
    return this.anchorCache;
  }

  // A release with x1e8 offsets under a x1e4 header made auto-scale sample all loaded tiles.
  // The widest real ZCTA is 8.4 degrees, below the 10 degree ceiling.
  private checkBounds(): ZipTable["bbox"] {
    const columns = ["bw", "bs", "be", "bn"].map(name => this.cols.get(name));
    if (columns.some(column => !column)) return null;
    const bbox = columns as NonNullable<ZipTable["bbox"]>;
    const [{ values: bw, scale: sBw }, { values: bs, scale: sBs },
      { values: be, scale: sBe }, { values: bn, scale: sBn }] = bbox;
    const S = this.sentinel;

    let maxSpan = 0;
    let worstRow = -1;
    for (let row = 0; row < this.n; row++) {
      if (bw[row] === S || bs[row] === S || be[row] === S || bn[row] === S) continue;
      const span = Math.max(be[row] / sBe - bw[row] / sBw, bn[row] / sBn - bs[row] / sBs);
      if (span > maxSpan) {
        maxSpan = span;
        worstRow = row;
      }
    }

    if (maxSpan > MAX_BBOX_SPAN_DEG) {
      console.error(
        `[ZipTable] bbox scale check failed: widest box is ${maxSpan.toFixed(1)} degrees at ZIP ` +
          `${this.zips[worstRow]} (ceiling ${MAX_BBOX_SPAN_DEG}). Auto-scale falls back to the national scale.`,
      );
      return null;
    }
    return bbox;
  }

  materialize(row: number): ZipData | null {
    if (row < 0 || row >= this.n) return null;
    const out: Record<string, unknown> = { zipCode: this.zips[row] };
    for (const [name, column] of this.cols) {
      out[FIELD_OF[name] ?? name] = column.dict !== undefined
        ? this.textAt(column, row)
        : this.numberAt(column, row);
    }
    out.period_end = this.header.period_end;
    return out as unknown as ZipData;
  }

  get(zip: string): ZipData | null {
    return this.materialize(this.rowOf(zip));
  }

  /** Every row as an object. Export only; memoized (~173 ms). */
  toRecord(): Record<string, ZipData> {
    if (this.recordCache) return this.recordCache;
    mark("store:materializeAll:start");
    const rec: Record<string, ZipData> = {};
    for (let i = 0; i < this.n; i++) {
      rec[this.zips[i]] = this.materialize(i)!;
    }
    measure("store:materializeAll", "store:materializeAll:start", { zips: this.n });
    return (this.recordCache = rec);
  }
}
