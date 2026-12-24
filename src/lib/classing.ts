import type { ZipData } from "@/components/dashboard/map/types";
import type { ClassingSpec } from "./class-source";
import { CLASSES } from "./choropleth";

// Linear interpolation matches numpy's default on a sorted sample.
function percentile(sorted: number[], p: number): number {
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index);
  const fraction = index - low;
  return sorted[low] * (1 - fraction) + sorted[Math.ceil(index)] * fraction;
}

export function fitBreaks(scheme: string | undefined, sample: number[]): number[] | null {
  if (!scheme || sample.length < CLASSES) return null;
  let boundary: (i: number) => number;
  if (scheme === "equal_interval_0_100") {
    boundary = i => (100 * i) / CLASSES;
  } else {
    const sorted = [...sample].sort((a, b) => a - b);
    if (scheme === "quantile") {
      boundary = i => percentile(sorted, i / CLASSES);
    } else if (scheme === "log_equal_p1_p99") {
      const positive = sorted[0] > 0 ? sorted : sorted.filter(v => v > 0);
      if (positive.length < CLASSES) return null;
      const low = Math.log10(percentile(positive, 0.01));
      const high = Math.log10(percentile(positive, 0.99));
      if (!(high > low)) return null;
      const step = (high - low) / CLASSES;
      boundary = i => 10 ** (low + step * i);
    } else return null;
  }

  // Match pipeline rounding. Only quantile classes may be empty after rounding.
  const edges: number[] = [];
  for (let i = 1; i < CLASSES; i++) {
    const edge = Math.round(boundary(i) * 1e4) / 1e4;
    const previous = edges[i - 2];
    if (edge < previous || (edge === previous && scheme !== "quantile")) return null;
    edges.push(edge);
  }
  return edges[0] === edges[edges.length - 1] ? null : edges;
}

export function areaBreaks(rows: readonly ZipData[], metric: string, spec: ClassingSpec): number[] | null {
  if (spec.scheme === "equal_interval_0_100") return null;
  const gated = spec.break_gate !== "all_reporting";
  const sample: number[] = [];
  for (const row of rows) {
    const value = row[metric as keyof ZipData];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (gated && (row.rel ?? 0) < 1) continue;
    sample.push(value);
  }
  return fitBreaks(spec.scheme, sample);
}
