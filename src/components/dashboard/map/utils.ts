import { uncertaintyFor } from "@/lib/change-noise";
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

export function createMetricPopupContent(data: ZipData, selectedMetric: string): HTMLElement {
  const root = document.createElement("div");

  if (!data?.zipCode) {
    root.className = "p-2";
    root.textContent = "No data available";
    return root;
  }

  const metricInfo = METRICS[selectedMetric];
  const value = metricInfo ? data[metricInfo.key] : null;
  const formattedValue = typeof value === "number" && isFinite(value)
    ? formatMetricValue(value, metricInfo?.format || "number")
    : "N/A";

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
  add("font-normal", ` ${formattedValue}`, row);

  const rse = uncertaintyFor(data, selectedMetric);
  if (rse !== null && typeof data.homes_sold === "number") {
    const sales = data.homes_sold;
    add(
      "text-xs text-gray-500 mt-1",
      `±${(rse * 100).toFixed(1)}% (${sales.toLocaleString()} ${sales === 1 ? "sale" : "sales"})`,
    );
  }

  if (data.lisa && LISA_LABELS[data.lisa]) add("text-xs text-gray-500", LISA_LABELS[data.lisa]);
  add("text-[10px] text-gray-400 mt-1 flex items-center", "Click ZIP code to view details");
  return root;
}

// The permutation screen is descriptive. Avoid claims of statistical significance.
export const LISA_LABELS: Record<number, string> = {
  3: "Cheaper than the ZIPs around it",
  4: "More expensive than the ZIPs around it",
};
