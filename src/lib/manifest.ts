// `manifest.json`, plus the handoff from the boot script in index.html, which starts the
// manifest and paint fetches before the bundle parses.

import { cachedRequest, fetchData } from "./data-url";
import { ZIP_SPACE } from "./snapshot";

export interface PaintAsset {
  file: string;
  bytes: number;
  sha256: string;
  zips_set: number;
  max_byte: number;
  fade_exempt: boolean;
}

export interface Manifest {
  release_id?: string;
  generated_utc: string;
  classes: number;
  redfin: {
    period_end: string | null; period_begin: string | null; vintage: string;
    /** metric -> ZIP -> a level too extreme to use, kept only to be shown. */
    odd_values?: Record<string, Record<string, number>>;
  };
  zhvi: { period_end: string | null };
  assets: { paint: Record<string, PaintAsset>; snapshot: string; history?: string };
  /** `break_gate`: `rankable` for estimates, `all_reporting` for exact counts. */
  classing: Record<string, {
    scheme: string; breaks: number[]; class_counts: number[];
    break_gate?: string | null;
  }>;
  noise: {
    K: number;
    rankable_rse: number;
    rankable_n_implied: number;
    rankable_zips: number;
    reporting_zips: number;
    tiers: Record<string, number>;
  };
  /** ZCTA counts by reporting source. `no_data` areas are drawn grey, distinct from zero. */
  coverage?: {
    both?: number;
    redfin_only?: number;
    zhvi_only?: number;
    no_data?: number;
    /** States Redfin publishes no sales for. */
    no_sales_states?: string[];
  } & Record<string, unknown>;
  spatial?: {
    /** LISA class -> ZIP count (`ns`, `HH`, `LL`, `LH`, `HL`). */
    class_counts?: Record<string, number>;
  } & Record<string, unknown>;
  forecast?: {
    backtest?: { coverage?: { empirical_quantiles?: Record<string, number> } } & Record<string, unknown>;
  } & Record<string, unknown>;
}

/** LH + HL outlier count, or null when the spatial stage did not run. */
export function outlierCount(mf: Manifest | null): number | null {
  const c = mf?.spatial?.class_counts;
  if (!c) return null;
  return (c.LH ?? 0) + (c.HL ?? 0);
}

interface BootPayload {
  manifest: Manifest;
  paint: ArrayBuffer;
  metric: string;
}

type BootWindow = Window & {
  __domapusBoot?: Promise<BootPayload | null>;
  __domapusManifest?: Promise<Manifest | null>;
};

const paintPromises = new Map<string, Promise<ArrayBuffer>>();

/** The boot fetch, if it succeeded. Safe to read repeatedly: `PaintTable.from` does not consume the buffer. */
export function boot(): Promise<BootPayload | null> {
  return (window as BootWindow).__domapusBoot?.then((payload) => {
    if (payload?.paint.byteLength === ZIP_SPACE) {
      const file = payload.manifest.assets?.paint?.[payload.metric]?.file;
      if (file && !paintPromises.has(file)) paintPromises.set(file, Promise.resolve(payload.paint));
    }
    return payload;
  }) ?? Promise.resolve(null);
}

/** The manifest can be ready while the boot paint is still downloading. */
export function bootManifest(): Promise<Manifest | null> | undefined {
  return (window as BootWindow).__domapusManifest;
}

/** `fresh` revalidates past the HTTP cache: Pages serves JSON with max-age=600. */
export function fetchManifest(fresh = false): Promise<Manifest> {
  return fetchData<Manifest>("manifest.json", r => r.json(), {
    cache: fresh ? "no-cache" : "default", signal: AbortSignal.timeout(30_000),
  });
}

/** Share requests and buffers by immutable paint filename. */
export function fetchPaint(manifest: Manifest, metric: string): Promise<ArrayBuffer> {
  const asset = manifest.assets?.paint?.[metric];
  if (!asset) throw new Error(`manifest declares no paint table for ${metric}`);
  const { file } = asset;
  // A short body still reaches PaintTable.from, but is not cached.
  return cachedRequest(paintPromises, file, () =>
    fetchData(file, response => response.arrayBuffer(), { signal: AbortSignal.timeout(30_000) }),
    buffer => buffer.byteLength === ZIP_SPACE,
  );
}

export function prefetchPaints(manifest: Manifest): void {
  for (const metric of Object.keys(manifest.assets.paint)) {
    void fetchPaint(manifest, metric).catch(() => {});
  }
}
