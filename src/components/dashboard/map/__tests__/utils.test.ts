import { describe, it, expect } from "vitest";
import { formatMetricValue, formatChange, createMetricPopupContent } from "../utils";
import { getStateName } from "@/lib/states";
import type { FormatType } from "../utils";
import type { ChangeFormat } from "@/lib/metrics";
import type { ZipData } from "../types";
import { makeZip } from "@/test/zip-data";

describe("formatMetricValue", () => {
  it.each<[number | null | undefined, FormatType, string]>([
    [1234567, "price", "$1,234,567"],
    [25.5, "percent", "25.5%"],
    [10, "percent", "10.0%"],
    [1234, "number", "1,234"],
    [50, "days", "50 days"],
    [4.9, "months", "4.9 months"],
    [null, "price", "N/A"],
    [undefined, "percent", "N/A"],
    [NaN, "number", "N/A"],
  ])("formats %s as %s (%s)", (value, format, text) => {
    expect(formatMetricValue(value, format)).toBe(text);
  });
});

describe("formatChange", () => {
  it.each([
    [5.5, "+5.5%", true, false],
    [-3.2, "-3.2%", false, false],
    [0, "0.0%", false, true],
    [null, "N/A", false, true],
    [undefined, "N/A", false, true],
  ] as const)("formats %s with the correct sign and zero flags", (value, formatted, isPositive, isZero) => {
    expect(formatChange(value)).toEqual({ formatted, isPositive, isZero });
  });

  it.each<[number, ChangeFormat | undefined, string]>([
    [16.55, "days", "+17 days"],
    [-24.96, "days", "-25 days"],
    [1, "days", "+1 day"],
    [-1.38, "months", "-1.4 months"],
    [2.27, "ppt", "+2.3 pts"],
    [4.23, undefined, "+4.2%"],
  ])("formats %s in %s as %s", (value, format, expected) => {
    expect(formatChange(value, format).formatted).toBe(expected);
  });
});

it.each([
  ["CA", "California"], ["NY", "New York"], ["TX", "Texas"], ["ca", "California"], ["ny", "New York"],
  ["XX", "XX"], [null, "N/A"], [undefined, "N/A"],
])("getStateName(%s) returns %s", (code, expected) => {
  expect(getStateName(code)).toBe(expected);
});

describe("createMetricPopupContent", () => {
  const base = makeZip({ zipCode: "90210", city: "Beverly Hills", state: "CA", zhvi: 3500000 });

  it.each([
    [base, ["90210", "Beverly Hills", "California", "$3,500,000"]],
    [{ ...base, zhvi: null }, ["No Zillow estimate"]],
    [{} as ZipData, ["No data available"]],
  ] as const)("renders the expected popup text for %j", (data, expected) => {
    const el = createMetricPopupContent(data, "zhvi");
    for (const text of expected) expect(el.textContent).toContain(text);
  });

  it("treats markup in the data as text", () => {
    const el = createMetricPopupContent({ ...base, city: '<img src=x onerror="window.__pwned=1">' }, "zhvi");
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("<img src=x onerror=");
  });
});
