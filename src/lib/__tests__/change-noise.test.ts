import { describe, expect, it } from "vitest";
import { differenceNoise, yoyNoise } from "../change-noise";
import { makeZip } from "@/test/zip-data";

describe("yoyNoise", () => {
  const sale = { median_sale_price: 500_000, msp_rse: 0.1, homes_sold_yoy: 0 };
  const dom = { median_dom: 40, dom_rse: 0.2, homes_sold_yoy: 0 };

  it.each([
    ["price up 20%, sales flat", "median_sale_price", { ...sale, median_sale_price_yoy: 20 },
      expect.closeTo(0.2828, 3)],
    ["price up 35%, sales doubled", "median_sale_price",
      { ...sale, median_sale_price_yoy: 35, homes_sold_yoy: 100 }, expect.closeTo(0.3464, 3)],
    ["days on market up 10 days", "median_dom", { ...dom, median_dom_yoy: 10 }, expect.any(Number)],
    ["price outside the band", "median_sale_price", { ...sale, median_sale_price_yoy: 40 }, null],
    ["days outside the band", "median_dom", { ...dom, median_dom_yoy: 30 }, null],
    ["metric without a model", "zhvi", { zhvi: 1, zhvi_yoy: 0.1, msp_rse: 0.5 }, null],
    ["missing error estimate", "median_sale_price",
      { ...sale, msp_rse: null, median_sale_price_yoy: 1 }, null],
    ["zero prior days", "median_dom", { median_dom: 5, dom_rse: 0.2, median_dom_yoy: 5 }, null],
  ] as const)("evaluates YoY noise for %s", (_case, metric, zip, expected) => {
    expect(yoyNoise(makeZip(zip), metric)).toEqual(expected);
  });
});

it("combines both ZIPs' errors to evaluate a gap", () => {
  const a = makeZip({ median_sale_price: 400_000, msp_rse: 0.1 });
  const gap = (price: number) => differenceNoise(a, { ...a, median_sale_price: price }, "median_sale_price");
  expect(gap(480_000)).toBeCloseTo(0.2828, 3);
  expect(gap(600_000)).toBeNull();
});
