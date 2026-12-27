import { describe, expect, it } from "vitest";
import { changeNote, gapNote, missingReason, noSalesNote, oddValue, thinSample } from "../change-noise";
import { METRICS } from "../metrics";
import type { Manifest } from "../manifest";
import { makeZip } from "@/test/zip-data";

const manifest = {
  redfin: { odd_values: { median_dom: { 55713: 6916 } } }, coverage: { no_sales_states: ["LA"] },
} as unknown as Manifest;

describe("which changes turn grey", () => {
  it.each([
    ["two sales now", "median_sale_price", { homes_sold: 2, homes_sold_yoy: -90 }, "based on fewer than 3 sales"],
    ["twelve now, two a year ago", "median_dom", { homes_sold: 12, homes_sold_yoy: 500 }, "based on fewer than 3 sales"],
    ["three now and a year ago", "median_sale_price", { homes_sold: 3, homes_sold_yoy: 0 }, null],
    ["a list price, judged by new listings", "median_list_price",
      { new_listings: 1, homes_sold: 40 }, "based on fewer than 3 new listings"],
    ["a count, judged by itself", "active_listings", { active_listings: 2 }, "based on fewer than 3 active listings"],
    ["last year's count unknown", "median_sale_price", { homes_sold: 9 }, null],
    ["Zillow's index", "zhvi", { homes_sold: 1 }, null],
  ] as const)("%s", (_case, metric, zip, expected) => {
    expect(changeNote(makeZip(zip), metric)).toBe(expected);
  });

  it("covers every metric but Zillow's, and either ZIP of a pair", () => {
    const bare = makeZip({ homes_sold: 1, new_listings: 1, pending_sales: 1, active_listings: 1, inventory: 1 });
    const free = Object.keys(METRICS).filter(metric => thinSample(bare, metric) === null);
    expect(free).toEqual(["zhvi"]);
    const busy = makeZip({ homes_sold: 80 });
    expect(gapNote(busy, bare, "median_sale_price")).toBe("based on fewer than 3 sales");
    expect(gapNote(busy, busy, "median_sale_price")).toBeNull();
  });
});

describe("numbers that are missing or unusable", () => {
  it("says why a value is missing", () => {
    const reason = (zip: Parameters<typeof makeZip>[0], metric: string) => missingReason(manifest, makeZip(zip), metric);
    expect(reason({}, "zhvi")).toBe("No Zillow estimate");
    expect(reason({ state: "TX" }, "median_sale_price")).toBe("No sales reported");
    expect(reason({ state: "TX", homes_sold: 4 }, "median_dom")).toBe("Not reported by Redfin");
    expect(reason({ state: "LA" }, "median_sale_price"))
      .toBe("Redfin does not currently publish sales data for Louisiana.");
  });

  it("works with a release that has neither list", () => {
    const old = { redfin: {}, coverage: {} } as unknown as Manifest;
    const zip = makeZip({ zipCode: "55713", state: "LA" });
    expect([oddValue(old, zip, "median_dom"), noSalesNote(old, "LA")]).toEqual([null, null]);
    expect([oddValue(manifest, zip, "median_dom"), oddValue(manifest, zip, "median_ppsf")]).toEqual([6916, null]);
  });
});
