import { METRICS } from "@/lib/metrics";
import type { ZipData } from "./map/types";

export function metricRows(keys: string[], primary: ZipData, comparison?: ZipData) {
  const visible = (value: number | null | undefined) => value === undefined || Number.isFinite(value);
  return keys.flatMap(key => {
    const metric = METRICS[key];
    if (!metric) return [];
    const value = primary[metric.key] as number | null | undefined;
    const other = comparison?.[metric.key] as number | null | undefined;
    return visible(value) || (comparison && visible(other)) ? [{ metric, value, other }] : [];
  });
}
