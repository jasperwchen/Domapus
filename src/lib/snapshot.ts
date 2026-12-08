// `zip-data.json`. Column-major: `d[j]` is column j. `f` is positional, so a misnamed
// index reads the neighbouring column.

/** Int32 minimum. Declared in the envelope; never assume it. */
export const NULL_SENTINEL = -2147483648;

export const ZIP_SPACE = 100_000;

export interface SnapshotColumns {
  release_id?: string;
  format: "domapus-snapshot";
  version: number;
  null_sentinel: number;
  built_utc: string;
  period_end: string | null;
  dicts: Record<string, string[]>;
  scales: Record<string, number>;
  f: string[];
}

export interface SnapshotHeader extends SnapshotColumns {
  /** Start of Redfin's rolling window. Paired with `period_end` for the label. */
  period_start: string | null;
  /** Verbatim, e.g. "Rolling 3 Months". Never label it as a day count (the window is 89-92 days). */
  frequency: string;
  /** Redfin's LAST UPDATED, which tracks when the data was cured. */
  vintage: string;
  zhvi_month: string | null;
  classes: number;
  /** Class edges for the 8 painted columns only. `classes - 1` of them each. */
  breaks: Record<string, number[]>;
  classing: Record<string, string>;
  z: string[];
  metro_order?: string[];
}

/** The envelope plus its column data, as it arrives off the wire. */
export interface SnapshotPayload extends SnapshotHeader {
  d: number[][];
}

export interface SnapshotPackHeader extends SnapshotColumns {
  release_id: string;
  n: number;
}

export interface SnapshotPackPayload extends SnapshotPackHeader {
  d: number[][];
}

export function isSnapshotPayload(v: unknown): v is SnapshotPayload | SnapshotPackPayload {
  if (!v || typeof v !== "object") return false;
  const p = v as Partial<SnapshotPayload & SnapshotPackPayload>;
  return (
    p.format === "domapus-snapshot" &&
    Array.isArray(p.f) &&
    (Array.isArray(p.z) || (typeof p.release_id === "string" && typeof p.n === "number" &&
      Number.isInteger(p.n) && p.n >= 0)) &&
    Array.isArray(p.d)
  );
}

export function transposeSnapshot(payload: SnapshotPayload | SnapshotPackPayload, onColumn?: (j: number) => void) {
  const { d, ...header } = payload;
  const n = "z" in header ? header.z.length : header.n;
  if (d.length !== header.f.length) {
    throw new Error(`Snapshot is malformed: ${d.length} columns for ${header.f.length} names`);
  }
  const buffers: Record<string, ArrayBuffer> = {};
  for (let j = 0; j < header.f.length; j++) {
    const src = d[j];
    if (src.length !== n) {
      throw new Error(`Snapshot is malformed: column ${header.f[j]} has ${src.length} values for ${n} ZIPs`);
    }
    buffers[header.f[j]] = Int32Array.from(src).buffer;
    onColumn?.(j);
  }
  return { header, buffers };
}
