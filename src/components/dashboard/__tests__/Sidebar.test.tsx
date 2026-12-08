import { act, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { snapshot } from "@/test/packed-snapshot";
import { cutSnapshotPacks } from "@/lib/snapshot-packs";
import { transposeSnapshot } from "@/lib/snapshot";
import { ZipTable } from "@/lib/zip-table";
import { Sidebar } from "../Sidebar";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/history", () => ({ loadHistory: vi.fn() }));
vi.mock("../Sparkline", () => ({ Sparkline: () => null }));

it("shows placeholders for missing metrics and fills them without reopening the details", async () => {
  const packs = cutSnapshotPacks(snapshot);
  const core = transposeSnapshot(packs.core);
  if (!("z" in core.header)) throw Error("Core has no ZIP index");
  const store = ZipTable.from(core.header, core.buffers);
  const { header, buffers } = transposeSnapshot(packs.median_sale_price);
  if ("z" in header) throw Error("Only core should have a ZIP index");
  const sold = transposeSnapshot(packs.homes_sold);
  if ("z" in sold.header) throw Error("Only core should have a ZIP index");
  const merged = store.merge(header, buffers).merge(sold.header, sold.buffers);
  const zipData = store.get("07030")!;
  const props = {
    zipData, isOpen: true, onClose: vi.fn(), selectedMetric: "median_sale_price",
    mode: "detail" as const, onModeChange: vi.fn(), compareZip: null, onCompareZipChange: vi.fn(),
  };
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<Sidebar {...props} store={store} />); });
  const hero = screen.getAllByText("Median Sale Price")[0].parentElement!;
  expect(within(hero).getAllByRole("status", { name: "Loading metric" })).toHaveLength(2);
  expect(within(hero).queryByText(/n\/a|no data/i)).toBeNull();

  await act(async () => { view.rerender(<Sidebar {...props} store={merged} />); });
  expect(within(hero).queryByRole("status", { name: "Loading metric" })).toBeNull();
  expect(within(hero).getByText(/^\$[\d,]+$/)).toBeVisible();
});

it("fills the comparison when a missing metric pack arrives", async () => {
  const packs = cutSnapshotPacks(snapshot);
  const core = transposeSnapshot(packs.core);
  if (!("z" in core.header)) throw Error("Core has no ZIP index");
  const base = ZipTable.from(core.header, core.buffers);
  const { header, buffers } = transposeSnapshot(packs.zhvi);
  if ("z" in header) throw Error("Only core should have a ZIP index");
  const merged = base.merge(header, buffers);
  const props = {
    zipData: base.get("07030"), compareZip: base.get("97232"), mode: "compare" as const,
    isOpen: true, onClose: vi.fn(), selectedMetric: "zhvi", onModeChange: vi.fn(), onCompareZipChange: vi.fn(),
  };
  const view = render(<Sidebar {...props} store={base} />);
  const row = (await screen.findByText("Zillow Home Value Index")).parentElement!;
  expect(within(row).getAllByRole("status", { name: "Loading metric" })).toHaveLength(3);
  expect(within(row).queryByText(/n\/a|no data/i)).toBeNull();

  view.rerender(<Sidebar {...props} store={merged} />);
  expect(within(row).queryByRole("status", { name: "Loading metric" })).toBeNull();
  expect(within(row).getAllByText(/^\$[\d,]+$/)).toHaveLength(2);
});
