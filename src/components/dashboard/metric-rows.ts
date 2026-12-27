import { METRICS } from "@/lib/metrics";
import type { ZipData } from "./map/types";
import { oddValue } from "@/lib/change-noise";
import type { Manifest } from "@/lib/manifest";

export function metricRows(keys: string[], manifest: Manifest | null, primary: ZipData, comparison?: ZipData) {
  const visible = (value: number | null | undefined) => value === undefined || Number.isFinite(value);
  return keys.flatMap(key => {
    const metric = METRICS[key];
    if (!metric) return [];
    const value = primary[metric.key] as number | null | undefined;
    const other = comparison?.[metric.key] as number | null | undefined;
    const odd = oddValue(manifest, primary, key);
    const otherOdd = comparison ? oddValue(manifest, comparison, key) : null;
    return visible(value) || odd !== null || (comparison && (visible(other) || otherOdd !== null))
      ? [{ metric, value, other, odd, otherOdd }] : [];
  });
}
