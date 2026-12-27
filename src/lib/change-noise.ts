import type { ZipData } from "@/components/dashboard/map/types";
import type { Manifest } from "./manifest";
import { getStateName } from "./states";

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function uncertaintyFor(zip: ZipData, metric: string): number | null {
  if (metric === "median_sale_price" && num(zip.msp_rse)) return zip.msp_rse;
  if (metric === "median_dom" && num(zip.dom_rse)) return zip.dom_rse;
  return null;
}

type Count = "homes_sold" | "new_listings" | "pending_sales" | "active_listings" | "inventory";
const NOUNS: Record<Count, [one: string, many: string]> = {
  homes_sold: ["sale", "sales"],
  new_listings: ["new listing", "new listings"],
  pending_sales: ["pending sale", "pending sales"],
  active_listings: ["active listing", "active listings"],
  inventory: ["home for sale", "homes for sale"],
};

/** The count each Redfin number is worked out from. Zillow's index has none. */
const COUNT_OF: Record<string, Count> = {
  median_sale_price: "homes_sold", median_ppsf: "homes_sold", homes_sold: "homes_sold", median_dom: "homes_sold",
  sold_above_list: "homes_sold", avg_sale_to_list_ratio: "homes_sold", months_of_supply: "homes_sold",
  median_list_price: "new_listings", median_list_ppsf: "new_listings", new_listings: "new_listings",
  off_market_in_two_weeks: "pending_sales", pending_sales: "pending_sales",
  active_listings: "active_listings", inventory: "inventory",
};

/**
 * Below this a number describes one or two homes, not a market. It greys 20% of sale-price changes
 * and at most that share of any other metric. A two-standard-error test greyed 91% and hid the trend.
 */
export const MIN_SAMPLE = 3;

export const countText = (n: number, metric: string) =>
  `${n.toLocaleString()} ${NOUNS[COUNT_OF[metric]][n === 1 ? 0 : 1]}`;

/** Homes sold, listings and the like are exact counts, not estimates from a sample. */
export const isCount = (metric: string) => COUNT_OF[metric] === metric;

/** The count behind a number when it is too small to trust. */
export function thinSample(zip: ZipData, metric: string): number | null {
  const count = COUNT_OF[metric];
  const now = count && zip[count];
  return num(now) && now < MIN_SAMPLE ? now : null;
}

function note(metric: string) {
  return `based on fewer than ${MIN_SAMPLE} ${NOUNS[COUNT_OF[metric]][1]}`;
}

/** Why a change on last year is drawn grey, or null when it keeps its color. */
export function changeNote(zip: ZipData, metric: string): string | null {
  const count = COUNT_OF[metric];
  if (!count) return null;
  if (thinSample(zip, metric) !== null) return note(metric);
  const now = zip[count];
  const yoy = zip[`${count}_yoy`];
  return num(now) && num(yoy) && yoy > -100 && Math.round(now / (1 + yoy / 100)) < MIN_SAMPLE ? note(metric) : null;
}

/** The same for the gap between two ZIPs. */
export function gapNote(a: ZipData, b: ZipData, metric: string): string | null {
  return thinSample(a, metric) !== null || thinSample(b, metric) !== null ? note(metric) : null;
}

/** A level too extreme to use. The pipeline leaves it out of every calculation; the page still shows it. */
export function oddValue(manifest: Manifest | null | undefined, zip: ZipData, metric: string): number | null {
  return manifest?.redfin.odd_values?.[metric]?.[zip.zipCode] ?? null;
}
export const ODD_NOTE = "Unusual value, left out of every calculation";

/** The sentence for a state Redfin has stopped covering, or null. */
export function noSalesNote(manifest: Manifest | null | undefined, state: string | null): string | null {
  return state && manifest?.coverage?.no_sales_states?.includes(state)
    ? `Redfin does not currently publish sales data for ${getStateName(state)}.` : null;
}

/** Why a metric has no value here. */
export function missingReason(manifest: Manifest | null | undefined, zip: ZipData, metric: string): string {
  const count = COUNT_OF[metric];
  if (!count) return "No Zillow estimate";
  const state = noSalesNote(manifest, zip.state);
  if (state) return state;
  return num(zip[count]) && zip[count]! > 0 ? "Not reported by Redfin" : `No ${NOUNS[count][1]} reported`;
}
