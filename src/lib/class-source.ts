import type * as maplibregl from "maplibre-gl";
import type { PaintTable } from "./paint-table";
import { span } from "./perf";
import { fitBreaks } from "./classing";
import { WIRE_OF, type ZipTable } from "./zip-table";

export interface ClassSource {
  // -1 for no data.
  classOf(zip: string): number;
  readonly epoch: number;
  readonly zips: readonly string[];
  readonly breaks: readonly number[];
}

// Module-wide so two sources never share an epoch (the painter would skip a redraw).
let nextEpoch = 1;

export function classify(value: number, breaks: readonly number[]): number {
  let k = 0;
  while (k < breaks.length && value >= breaks[k]) k++;
  return k;
}

export class PaintTableSource implements ClassSource {
  readonly epoch = nextEpoch++;
  constructor(
    private readonly table: PaintTable,
    readonly breaks: readonly number[] = [],
    readonly zips: readonly string[],
    _metric?: string,
  ) {}

  classOf(zip: string): number {
    return this.table.classOf(zip);
  }
}

export interface ClassingSpec {
  scheme?: string;
  break_gate?: string | null;
  breaks?: readonly number[];
}

// Use the pipeline's scheme and gate. Plain quantiles put 28.6% in the darkest two classes vs 6% fixed.
export class ViewportClassSource extends PaintTableSource {
  private readonly classes?: Map<string, number>;

  constructor(
    store: ZipTable,
    table: PaintTable,
    metric: string,
    visibleRows: Int32Array,
    spec: ClassingSpec = {},
  ) {
    const wire = WIRE_OF[metric] ?? metric;
    const gated = spec.break_gate !== "all_reporting";

    const sample: number[] = [];
    for (let i = 0; i < visibleRows.length; i++) {
      const row = visibleRows[i];
      const v = store.valueAt(wire, row);
      if (v === null) continue;
      if (gated && (store.valueAt("rel", row) ?? 0) < 1) continue;
      sample.push(v);
    }

    const fitted = span("class:breaks", () => fitBreaks(spec.scheme, sample), { metric, n: sample.length });
    super(table, fitted ?? spec.breaks, store.zips);
    if (!fitted) return;

    this.classes = span("class:assign", () => {
      const classes = new Map<string, number>();
      for (let i = 0; i < visibleRows.length; i++) {
        const row = visibleRows[i];
        const v = store.valueAt(wire, row);
        if (v !== null) classes.set(store.zips[row], classify(v, fitted));
      }
      return classes;
    }, { metric });
  }

  classOf(zip: string): number {
    return this.classes ? this.classes.get(zip) ?? -1 : super.classOf(zip);
  }
}

// Loaded tiles extend beyond the view. Intersect real polygon bounds for the sample.
export function visibleZipRows(
  loaded: readonly string[],
  store: ZipTable,
  b: maplibregl.LngLatBounds,
): Int32Array {
  const west = b.getWest();
  const south = b.getSouth();
  const east = b.getEast();
  const north = b.getNorth();

  const out = new Int32Array(loaded.length);
  let k = 0;
  for (const zip of loaded) {
    const row = store.rowOf(zip);
    if (row < 0) continue;
    const bounds = store.boundsOf(row);
    if (!bounds || bounds.east < west || bounds.west > east ||
        bounds.north < south || bounds.south > north) continue;
    out[k++] = row;
  }
  return out.subarray(0, k);
}
