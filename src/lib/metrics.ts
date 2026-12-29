// Metric metadata. Keys are `ZipData` field names. Only ZHVI has `momKey`: Redfin publishes
// no ZIP-level MoM (rolling three-month windows, NSA).

import type { ZipData } from "@/components/dashboard/map/types";

/** How a level is rendered. */
export type FormatType = "price" | "number" | "days" | "percent" | "months";

// DOM and months-of-supply YoY are differences in days and months.
export type ChangeFormat = "percent" | "ppt" | "days" | "months";

export interface MetricInfo {
  key: keyof ZipData;
  label: string;
  format: FormatType;
  /** Year-over-year companion, if the metric has one. */
  yoyKey?: keyof ZipData;
  yoyFormat?: ChangeFormat;
  momKey?: keyof ZipData;
  momFormat?: ChangeFormat;
  /** Offered in the map's metric dropdown. The rest are detail-panel only. */
  painted?: boolean;
}

type YearlyLevel<Key = keyof ZipData> = Key extends `${infer Level}_yoy`
  ? Level & keyof ZipData : never;
type MetricRow = [key: YearlyLevel, label: string, format: FormatType];

const YOY_FORMAT: Record<FormatType, ChangeFormat> = {
  price: "percent", number: "percent", days: "days", percent: "ppt", months: "months",
};

function metricTable(rows: MetricRow[], painted = false): Record<string, MetricInfo> {
  return Object.fromEntries(rows.map(([key, label, format]) => [key, {
    key, label, format, yoyKey: `${key}_yoy`,
    yoyFormat: YOY_FORMAT[format],
    ...(painted ? { painted: true } : {}),
  }]));
}

export const METRICS: Record<string, MetricInfo> = {
  zhvi: {
    key: "zhvi", label: "Typical Home Value (ZHVI)", format: "price",
    momKey: "zhvi_mom", momFormat: "percent",
    yoyKey: "zhvi_yoy", yoyFormat: "percent", painted: true,
  },
  ...metricTable([
    ["median_sale_price", "Median Sale Price", "price"],
    ["median_ppsf", "Median Price per Sq Ft", "price"],
    ["homes_sold", "Homes Sold", "number"],
    ["active_listings", "Active Listings", "number"],
    ["median_dom", "Median Days on Market", "days"],
    ["sold_above_list", "% Sold Above List", "percent"],
    ["months_of_supply", "Months of Supply", "months"],
  ], true),
  ...metricTable([
    ["median_list_price", "Median New Listing Price", "price"],
    ["median_list_ppsf", "Median Listing Price per Sq Ft", "price"],
    ["new_listings", "New Listings", "number"],
    ["pending_sales", "Pending Sales", "number"],
    ["inventory", "Inventory", "number"],
    ["avg_sale_to_list_ratio", "Sale-to-List Ratio", "percent"],
    ["off_market_in_two_weeks", "% Off Market in 2 Weeks", "percent"],
  ]),
};

export type MetricKey = keyof typeof METRICS;

/**
 * Detail panel groups: cost, pace, supply. Most-asked-for metric first in each.
 */
export const METRIC_GROUPS: { id: string; label: string; keys: string[] }[] = [
  {
    id: "prices",
    label: "Prices",
    keys: [
      "median_sale_price", "zhvi", "median_ppsf",
      "median_list_price", "median_list_ppsf", "avg_sale_to_list_ratio",
    ],
  },
  {
    id: "activity",
    label: "Sales activity",
    keys: [
      "homes_sold", "median_dom", "sold_above_list",
      "pending_sales", "new_listings", "off_market_in_two_weeks",
    ],
  },
  {
    id: "supply",
    label: "Supply",
    keys: ["active_listings", "inventory", "months_of_supply"],
  },
];

// Every metric belongs to exactly one group, or the panel silently drops it.
// This runs at module load, which is the only time it can fail usefully.
if (import.meta.env.DEV) {
  const grouped = METRIC_GROUPS.flatMap((g) => g.keys);
  const missing = Object.keys(METRICS).filter((k) => !grouped.includes(k));
  const unknown = grouped.filter((k) => !(k in METRICS));
  if (missing.length || unknown.length) {
    console.error(
      "[metrics] METRIC_GROUPS is out of sync with METRICS.",
      { notGrouped: missing, noSuchMetric: unknown },
    );
  }
}

export const PAINTED_METRICS: Record<string, MetricInfo> = Object.fromEntries(
  Object.entries(METRICS).filter(([, m]) => m.painted),
);

/** Human-readable label for a metric key, or a title-cased fallback. */
export function getMetricLabel(metric: string): string {
  const info = METRICS[metric];
  if (info) return info.label;
  return metric
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
