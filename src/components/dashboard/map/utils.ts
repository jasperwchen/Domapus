import { countText, isCount, missingReason, ODD_NOTE, oddValue, thinSample, uncertaintyFor } from "@/lib/change-noise";
import type { Manifest } from "@/lib/manifest";
import { getStateName } from "@/lib/states";
import { ZipData } from "./types";
import { METRICS, type ChangeFormat, type FormatType } from "@/lib/metrics";

export type { FormatType };

export function formatMetricValue(value: number | null | undefined, format: FormatType): string {
  if (value == null || isNaN(value)) return "N/A";
  if (format === "price") return `$${value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  if (format === "percent") return `${value.toFixed(1)}%`;
  if (format === "days") return `${Math.round(value).toLocaleString()} days`;
  if (format === "months") return `${value.toFixed(1)} months`;
  return value.toLocaleString();
}

export function formatChange(value: number | null | undefined, format: ChangeFormat = "percent") {
  const n = Number(value);
  if (value == null || isNaN(n)) return { formatted: "N/A", isPositive: false, isZero: true };
  const displayed = format === "days" ? Math.round(n) : n;
  const amount = format === "days" ? displayed.toLocaleString() : displayed.toFixed(1);
  let unit = "%";
  if (format === "ppt") unit = " pts";
  if (format === "days" || format === "months") {
    unit = " " + (Math.abs(displayed) === 1 ? format.slice(0, -1) : format);
  }
  const formatted = `${displayed > 0 ? "+" : ""}${amount}${unit}`;
  return { formatted, isPositive: n > 0, isZero: n === 0 };
}

/** How far to trust a level, in the words the panel and the popup share. */
export function certainty(zip: ZipData, metric: string): string | null {
  const few = thinSample(zip, metric);
  if (few !== null && !isCount(metric)) return `Based on ${countText(few, metric)}, very uncertain`;
  const rse = uncertaintyFor(zip, metric);
  return rse === null || typeof zip.homes_sold !== "number"
    ? null : `±${(rse * 100).toFixed(1)}% on ${countText(zip.homes_sold, metric)}`;
}

export function createMetricPopupContent(
  data: ZipData, selectedMetric: string, manifest: Manifest | null = null,
): HTMLElement {
  const root = document.createElement("div");

  if (!data?.zipCode) {
    root.className = "p-2";
    root.textContent = "No data available";
    return root;
  }

  const metricInfo = METRICS[selectedMetric];
  const value = metricInfo ? data[metricInfo.key] : null;
  const odd = oddValue(manifest, data, selectedMetric);
  const known = typeof value === "number" && isFinite(value);

  function add(className: string, text: string, parent: HTMLElement = root) {
    const el = document.createElement(parent === root ? "div" : "span");
    el.className = className;
    el.textContent = text;
    parent.appendChild(el);
    return el;
  }

  add("font-bold text-base", data.zipCode);
  add("text-sm text-gray-600", `${data.city || "Unknown City"}, ${getStateName(data.state)}`);
  const row = add("text-sm mt-2", "");
  add("font-semibold", `${metricInfo?.label || selectedMetric}:`, row);
  const format = metricInfo?.format || "number";
  if (known) add("font-normal", ` ${formatMetricValue(value, format)}`, row);
  else if (odd !== null) add("font-normal text-gray-500", ` ${formatMetricValue(odd, format)} !`, row).title = ODD_NOTE;
  else add("font-normal", ` ${missingReason(manifest, data, selectedMetric)}`, row);

  const trust = known ? certainty(data, selectedMetric) : null;
  if (trust) add("text-xs text-gray-500 mt-1", trust);

  if (data.lisa && LISA_LABELS[data.lisa]) add("text-xs text-gray-500", LISA_LABELS[data.lisa]);
  add("text-xs text-gray-500 mt-1 flex items-center", "Click ZIP code to view details");
  return root;
}

// The permutation screen is descriptive. Avoid claims of statistical significance.
export const LISA_LABELS: Record<number, string> = {
  3: "Cheaper than the ZIPs around it",
  4: "More expensive than the ZIPs around it",
};
