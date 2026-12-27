import { it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { loadHistory, type HistoryResult } from "@/lib/history";
import { Sparkline } from "../Sparkline";

vi.mock("@/lib/history", async original => ({
  ...await original<typeof import("@/lib/history")>(), loadHistory: vi.fn(),
}));

const months = Array.from({ length: 84 }, (_, i) => `${2019 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}-28`);
const values = months.map((_, i) => 100_000 + i * 1000);
const index = {
  periods: months, zhvi_months: months, horizons: [12], scales: { sig: 10000 },
  q: { 12: { "0.5": [-1, 1], "0.8": [-2, 2] } }, notes: {},
} as unknown as HistoryResult["index"];

async function chart(series: HistoryResult["series"], metric = "zhvi") {
  vi.mocked(loadHistory).mockResolvedValue({ index, series });
  const view = render(<Sparkline zipCode="02134" metric={metric} rangeHeld={0.8761} />);
  const line = await screen.findByRole("slider");
  return { line, ...view };
}

const pressed = () => screen.getAllByRole("button", { pressed: true }).map(b => b.textContent);

it("shows available Redfin history when the default Zillow series is absent", async () => {
  await chart({ msp: values, hs: values });
  expect(pressed()).toEqual(["Sale price", "All"]);
  fireEvent.click(screen.getByRole("button", { name: "Homes sold" }));
  expect(pressed()).toEqual(["Homes sold", "All"]);
});

it("opens on the metric the map shows and follows it", async () => {
  const { rerender } = await chart({ zhvi: values, msp: values, hs: values }, "median_sale_price");
  expect(pressed()[0]).toBe("Sale price");
  rerender(<Sparkline zipCode="02134" metric="homes_sold" />);
  expect(pressed()[0]).toBe("Homes sold");
});

it("cuts the chart to the last year or five", async () => {
  const { line } = await chart({ msp: values }, "median_sale_price");
  const points = () => Number(line.getAttribute("aria-valuemax")) + 1;
  expect(points()).toBe(84);
  fireEvent.click(screen.getByRole("button", { name: "5 years" }));
  expect(points()).toBe(61);
  fireEvent.click(screen.getByRole("button", { name: "1 year" }));
  expect(points()).toBe(13);
});

it("moves through the values from the keyboard, forecast included", async () => {
  const { line } = await chart({ zhvi: values, f: [190_000], sig: 100 });
  const text = () => line.getAttribute("aria-valuetext");
  expect(text()).toBe("Dec 2025: $183,000");
  fireEvent.keyDown(line, { key: "ArrowLeft" });
  expect(text()).toBe("Nov 2025: $182,000");
  fireEvent.keyDown(line, { key: "End" });
  expect(text()).toBe("Dec 2026, forecast: $190,000");
  fireEvent.keyDown(line, { key: "ArrowRight" });
  expect(text()).toBe("Dec 2026, forecast: $190,000");
  fireEvent.keyDown(line, { key: "Home" });
  expect(text()).toBe("Jan 2019: $100,000");
  expect(screen.getByText(/the 80% range held the actual value one year later 88% of the time/)).toBeVisible();
});

it("says why a new ZIP has no forecast", async () => {
  await chart({ zhvi: values.map((v, i) => i < 70 ? null : v) });
  expect(screen.getByText("No forecast: it needs at least 24 months of Zillow data.")).toBeVisible();
});
