import { act, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { makeZip } from "@/test/zip-data";
import type { Manifest } from "@/lib/manifest";
import type { ZipData } from "../map/types";
import { makeSnapshotPacks, snapshotStore, transposePack } from "@/test/packed-snapshot";
import { Sidebar } from "../Sidebar";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/history", () => ({ loadHistory: vi.fn() }));
vi.mock("../Sparkline", () => ({ Sparkline: () => null }));

const packs = makeSnapshotPacks();

function fixture(names: string[]) {
  const store = snapshotStore(packs.core);
  const merged = names.reduce((table, name) => {
    const { header, buffers } = transposePack(packs[name]);
    return table.merge(header, buffers);
  }, store);
  const props = {
    zipData: store.get("07030"), isOpen: true, manifest: null, onClose: vi.fn(),
    onModeChange: vi.fn(), onCompareZipChange: vi.fn(),
  };
  return { store, merged, props };
}

it.each([
  { mode: "detail" as const, metric: "median_sale_price", label: "Median Sale Price",
    names: ["median_sale_price", "homes_sold"], placeholders: 2, values: 1 },
  { mode: "compare" as const, metric: "zhvi", label: "Typical Home Value (ZHVI)",
    names: ["zhvi"], placeholders: 3, values: 2 },
])("fills $mode placeholders in place", async ({ mode, metric, label, names, placeholders, values }) => {
  const { store, merged, props: base } = fixture(names);
  const props = {
    ...base, selectedMetric: metric, mode,
    compareZip: mode === "compare" ? store.get("97232") : null,
  };
  const view = render(<Sidebar {...props} store={store} />);
  const labels = await screen.findAllByText(label);
  const row = within(labels[0].parentElement!);
  expect(row.getAllByRole("status", { name: "Loading metric" })).toHaveLength(placeholders);
  expect(row.queryByText(/n\/a|no data/i)).toBeNull();
  await act(async () => view.rerender(<Sidebar {...props} store={merged} />));
  expect(row.queryByRole("status", { name: "Loading metric" })).toBeNull();
  const amounts = row.getAllByText(/^\$[\d,]+$/);
  expect(amounts).toHaveLength(values);
  if (mode === "detail") expect(amounts[0]).toBeVisible();
});

const notes = {
  redfin: { odd_values: { median_dom: { 55713: 6916 } } }, coverage: { no_sales_states: ["LA"] },
} as unknown as Manifest;

async function show(zip: Partial<ZipData>, metric: string, other?: Partial<ZipData>) {
  const { props } = fixture([]);
  render(<Sidebar {...props} store={null} manifest={notes} selectedMetric={metric}
    zipData={makeZip({ zipCode: "10001", period_end: "2026-11-30", ...zip })} mode={other ? "compare" : "detail"}
    compareZip={other ? makeZip({ zipCode: "20001", ...other }) : null} />);
  if (other) await screen.findByRole("button", { name: "Clear comparison" });
}

it("warns beside a price that rests on two sales", async () => {
  await show({ median_sale_price: 300_000, msp_rse: 0.4, homes_sold: 2 }, "median_sale_price");
  expect(screen.getByText(/Based on 2 sales, very uncertain/)).toBeVisible();
});

it("shows an odd value in grey with a mark, and why others are missing", async () => {
  await show({ zipCode: "55713", homes_sold: 1 }, "median_dom");
  const values = screen.getAllByTitle("Unusual value, left out of every calculation");
  expect(values.map(v => v.textContent)).toEqual(["6,916 days", "6,916 days"]);
  expect(values[0]).toHaveClass("text-muted-foreground");
});

it.each(["zhvi", "median_sale_price"])("says once that Redfin has no Louisiana sales, on %s", async metric => {
  await show({ state: "LA", county: "Orleans Parish", zhvi: 250_000 }, metric);
  expect(screen.getAllByText(/Redfin does not currently publish sales data for Louisiana/)).toHaveLength(1);
  expect(screen.getByText("Orleans Parish")).toBeVisible();
  expect(screen.queryByText(/n\/a/i)).toBeNull();
});

it("states each difference in words", async () => {
  const a = { median_sale_price: 400_000, median_dom: 40, homes_sold: 10, months_of_supply: 2, sold_above_list: 20 };
  await show(a, "zhvi", {
    median_sale_price: 500_000, median_dom: 29, homes_sold: 5, months_of_supply: 2.5, sold_above_list: 30, zhvi: 1,
  });
  for (const text of ["25% higher", "11 days shorter", "50% fewer", "0.5 months more", "10 points higher", "No Zillow estimate"]) {
    expect(screen.getByText(text)).toBeVisible();
  }
});

it("draws no arrow beside a change that rounds to nothing", async () => {
  await show({ zhvi: 250_000, zhvi_mom: -0.04, zhvi_yoy: -0.5 }, "zhvi");
  expect(screen.getByTitle("-0.0% vs last month").querySelector("svg")).toBeNull();
  expect(screen.getAllByTitle("-0.5% vs last year")[0].querySelector("svg")).not.toBeNull();
});
