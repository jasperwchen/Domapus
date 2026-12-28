import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { Manifest } from "@/lib/manifest";
import Methodology from "../Methodology";

const published: Manifest = JSON.parse(readFileSync("public/data/manifest.json", "utf8"));
let manifest: Manifest;
vi.mock("@/lib/manifest", async (original) => ({
  ...await original<typeof import("@/lib/manifest")>(), fetchManifest: async () => manifest,
}));

async function page(change: Partial<Manifest> = {}) {
  manifest = { ...published, ...change };
  render(<MemoryRouter><Methodology /></MemoryRouter>);
  await screen.findByRole("heading", { name: "Limitations" });
  return document.querySelector("main")!.textContent!;
}
afterEach(cleanup);

it("prints the published figures and nothing unfinished", async () => {
  const text = await page();
  expect(text).toContain(`${published.classes} color groups`);
  expect(text).toContain(published.noise.rankable_n_implied.toString());
  expect(text).not.toMatch(/undefined|null|NaN|N\/A|\[object|, only ZIP codes with about\s*or/);
});

it("counts ZIPs with no sale price apart from low reliability", async () => {
  await page();
  const cells = (name: string) => [...screen.getByRole("cell", { name }).closest("tr")!.cells].map(c => c.textContent);
  const count = (name: string) => Number(cells(name).at(-1)!.replace(/,/g, ""));
  expect(["High", "Good", "Fair", "Low"].reduce((sum, name) => sum + count(name), 0)).toBe(published.noise.reporting_zips);
  expect(count("Low") + count("No sale price")).toBe(published.noise.tiers["0"]);
});

it("hides a section whose figures are not published", async () => {
  await page({ spatial: undefined, forecast: undefined });
  expect(screen.queryByRole("heading", { name: "Price outliers" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Home value forecast" })).toBeNull();
});

it("names a state Redfin leaves out, and explains the exclamation mark", async () => {
  const text = await page({
    coverage: { ...published.coverage, no_sales_states: ["LA"] },
    redfin: { ...published.redfin, odd_values: {} },
  });
  expect(text).toContain("Redfin does not currently publish sales data for Louisiana.");
  expect(text).toContain("Exclamation mark");
});
