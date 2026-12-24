// Per-ZIP history, fetched on click and cached: index.json once, then one bucket per ZIP4.
// Every failure returns null, so a dead network costs only the chart.

import { cachedRequest, fetchData } from "./data-url";
import type { Manifest } from "./manifest";

export interface SeriesNote {
  /** First period of a genuine in-panel discontinuity, or null for a restatement. */
  at: string | null;
  note: string;
}

export interface HistoryIndex {
  release_id?: string;
  bucket_depth: number;
  /** Redfin period ends, ascending. Length varies by release. */
  periods: string[];
  /** ZHVI months, ascending. */
  zhvi_months: string[];
  scales: Record<string, number>;
  horizons: number[];
  /** q[horizon][level] = [lo, hi] in units of the ZIP's own residual sigma. */
  q: Record<string, Record<string, [number, number]>>;
  notes: Record<string, SeriesNote>;
  buckets: string[];
}

export interface ZipHistory {
  msp?: (number | null)[];
  hs?: (number | null)[];
  zhvi?: (number | null)[];
  /** Forecast level at each of index.horizons, in whole dollars. */
  f?: (number | null)[];
  /** Residual sigma, scaled by index.scales.sig. */
  sig?: number;
}

export interface HistoryResult {
  index: HistoryIndex;
  series: ZipHistory;
}

type Bucket = Record<string, ZipHistory>;
type Cache<T> = Map<string, Promise<T | null>>;
let indexes: Cache<HistoryIndex> = new Map();
let buckets: Cache<Bucket> = new Map();
let release: Manifest | null = null;

export function setHistoryRelease(manifest: Manifest): void {
  if (release?.generated_utc === manifest.generated_utc && release?.release_id === manifest.release_id) return;
  release = manifest;
  // Replacing the caches keeps an old request from evicting its successor.
  indexes = new Map();
  buckets = new Map();
}

async function getJson<T>(name: string): Promise<T | null> {
  const file = (release?.assets.history ?? "history/<zip4>.json").replace("<zip4>", name);
  try {
    return await fetchData<T>(file, r => r.json(), { signal: AbortSignal.timeout(30_000) });
  } catch {
    return null;
  }
}

export async function loadHistory(zip: string): Promise<HistoryResult | null> {
  const expected = release;
  const index = await cachedRequest(indexes, "index", async () => {
    const idx = await getJson<HistoryIndex>("index");
    // A mismatched release or period axis would put a chart on the wrong dates.
    if (!idx || !Array.isArray(idx.periods) || !Array.isArray(idx.zhvi_months)
        || (expected?.release_id && idx.release_id !== expected.release_id)
        || (expected && (idx.periods.at(-1) !== expected.redfin.period_end
          || idx.zhvi_months.at(-1) !== expected.zhvi.period_end))) return null;
    return idx;
  }, Boolean);
  if (!index || expected !== release) return null;
  // Slice the zero-padded ZIP string, preserving New England and Puerto Rico's leading zero.
  const name = zip.slice(0, index.bucket_depth);
  const zips = await cachedRequest(buckets, name, () =>
    getJson<{ zips: Bucket }>(name).then(body => body?.zips ?? null), Boolean,
  );
  const series = zips?.[zip];
  if (!series || expected !== release) return null;
  return { index, series };
}

// The model is on log growth; q is published in units of the ZIP's residual sigma.
export function forecastBand(
  index: HistoryIndex,
  series: ZipHistory,
  horizonIdx: number,
  level: string,
): { point: number; lo: number; hi: number } | null {
  const point = series.f?.[horizonIdx];
  if (point == null || series.sig == null) return null;
  const q = index.q?.[String(index.horizons[horizonIdx])]?.[level];
  if (!q) return null;
  const sigma = series.sig / (index.scales.sig ?? 10000);
  return { point, lo: point * Math.exp(q[0] * sigma), hi: point * Math.exp(q[1] * sigma) };
}

/** Confidence levels the slider offers, in the order the pipeline publishes them. */
export function levelsOf(index: HistoryIndex): string[] {
  const first = index.horizons?.[0];
  const table = first == null ? undefined : index.q?.[String(first)];
  return table ? Object.keys(table).sort((a, b) => Number(a) - Number(b)) : [];
}
