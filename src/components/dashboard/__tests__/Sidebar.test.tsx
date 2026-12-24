import { act, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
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
    zipData: store.get("07030"), isOpen: true, onClose: vi.fn(),
    onModeChange: vi.fn(), onCompareZipChange: vi.fn(),
  };
  return { store, merged, props };
}

it.each([
  { mode: "detail" as const, metric: "median_sale_price", label: "Median Sale Price",
    names: ["median_sale_price", "homes_sold"], placeholders: 2, values: 1 },
  { mode: "compare" as const, metric: "zhvi", label: "Zillow Home Value Index",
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
