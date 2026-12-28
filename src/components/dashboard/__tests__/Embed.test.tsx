import { it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal } from "@/components/ui/modal";
import { Toaster } from "@/components/ui/toaster";
import { EmbedCredit, EmbedSection } from "../Embed";

it("says the HTML was copied, inside the export dialog that covers the page", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(<><Toaster /><Modal label="Export" onClose={() => {}}><EmbedSection metric="zhvi" /></Modal></>);
  fireEvent.click(screen.getByRole("button", { name: "Copy HTML" }));
  const message = await screen.findByText("HTML copied");
  expect(message.closest("dialog")).not.toBeNull();
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining("<iframe"));
  vi.unstubAllGlobals();
});

it("names the data source in the embed credit", () => {
  render(
    <MemoryRouter initialEntries={["/?embed=1&metric=median_sale_price"]}>
      <EmbedCredit label="Median Sale Price" source="Redfin" bottom={false} />
    </MemoryRouter>,
  );
  const link = screen.getByRole("link", { name: /Open this map on Domapus/ });
  expect(link.textContent).toContain("Data: Redfin");
  expect(link.getAttribute("href")).toBe(`${import.meta.env.BASE_URL}?metric=median_sale_price`);
});
