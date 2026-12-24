import { METRICS } from "./metrics";
import { CLASSES } from "./choropleth";

export const NO_DATA_LABEL = "No data reported";

export function hasLegendBreaks(breaks: readonly number[] | null | undefined): breaks is readonly number[] {
  return breaks?.length === CLASSES - 1;
}

export function formatLegendValue(value: number, metric: string): string {
  const format = METRICS[metric]?.format;
  if (format === "price") {
    if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
    if (value >= 1000) return `$${(value / 1000).toFixed(0)}k`;
    return `$${value.toFixed(0)}`;
  }
  if (format === "percent") return `${value.toFixed(0)}%`;
  if (format === "months") return value.toFixed(1);
  if (format === "days") return `${Math.round(value)}d`;
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : value.toLocaleString();
}

export interface LegendTick {
  i: number;
  label: string;
  pos: number;
}

// Tick positions follow the class edges even when some labels are omitted.
export function tickAt(b: readonly number[], count: number, metric: string): LegendTick[] {
  return Array.from({ length: count }, (_, k) => {
    const i = Math.round((k * (b.length - 1)) / (count - 1));
    return { i, label: formatLegendValue(b[i], metric), pos: (i + 1) / CLASSES };
  });
}
