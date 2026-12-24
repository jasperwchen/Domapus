// Only Zillow has monthly changes. Annual changes in time are differences in days or months.
type Level =
  | "zhvi" | "median_sale_price" | "median_list_price" | "median_ppsf" | "median_list_ppsf"
  | "homes_sold" | "pending_sales" | "new_listings" | "active_listings" | "inventory"
  | "median_dom" | "months_of_supply" | "avg_sale_to_list_ratio" | "sold_above_list"
  | "off_market_in_two_weeks";

export interface ZipData extends Record<Level | `${Level}_yoy`, number | null> {
  zipCode: string;
  city: string | null;
  county: string | null;
  state: string | null;
  metro: string | null;
  latitude: number | null;
  longitude: number | null;
  period_end: string | null;
  zhvi_mom: number | null;
  // Relative standard errors are fractions (0.046 means 4.6%). Reliability is for the sale sample.
  msp_rse: number | null;
  dom_rse: number | null;
  rel: number | null;
  /** Local Moran's I class, 0 ns, 1 HH, 2 LL, 3 LH, 4 HL. */
  lisa: number | null;
  // Polygon bounds as offsets from the anchor in degrees.
  bw: number | null;
  bs: number | null;
  be: number | null;
  bn: number | null;
  /** Coverage, 0 none, 1 Zillow, 2 Redfin, 3 both. */
  cov: number | null;
}
