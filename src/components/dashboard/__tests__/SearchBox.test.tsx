import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { snapshotStore } from "@/test/packed-snapshot";
import type { ZipTable } from "@/lib/zip-table";
import { toast } from "@/hooks/use-toast";
import { SearchBox } from "../SearchBox";

vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

const loaded = snapshotStore();

function setup(store: ZipTable | null = loaded) {
  const onSearch = vi.fn();
  const onPlaceSearch = vi.fn();
  const box = (current: ZipTable | null) =>
    <SearchBox onSearch={onSearch} onPlaceSearch={onPlaceSearch} store={current} />;
  const { rerender } = render(box(store));
  const input = screen.getByRole("combobox") as HTMLInputElement;
  const type = (value: string) => fireEvent.change(input, { target: { value } });
  const submit = () => fireEvent.submit(input.closest("form")!);
  return { onSearch, onPlaceSearch, input, type, submit, arrive: () => rerender(box(loaded)) };
}

describe("SearchBox", () => {
  it("selects the existing ZIP on focus and on a click while already focused", () => {
    const { input, type } = setup();
    type("10001");
    fireEvent.focus(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 5]);
    input.setSelectionRange(2, 2);
    fireEvent.click(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 5]);
    type("90210");
    expect(input.value).toBe("90210");
  });

  it("ignores empty input, keeps leading zeros, and repeats the same search", () => {
    const { onSearch, type } = setup();
    const submit = screen.getByRole("button", { name: "Search" });
    fireEvent.click(submit);
    expect(onSearch).not.toHaveBeenCalled();
    type("501");
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(onSearch.mock.calls).toEqual([["00501", 1], ["00501", 2]]);
  });

  it("suggests places for text, picks one, and clears it when emptied", () => {
    const { onSearch, onPlaceSearch, input, type, submit } = setup();
    type("pitts");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Pittsburgh, PAMetro"]);
    type("portland");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Portland, ORMetro", "Portland, ORCity"]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    submit();
    expect(onPlaceSearch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "city", zips: ["97232"] }));
    expect(input.value).toBe("Portland, OR");
    expect(onSearch).not.toHaveBeenCalled();
    type("");
    expect(onPlaceSearch).toHaveBeenLastCalledWith(null);
  });

  it.each([
    ["97232-1234", "97232"], ["1 Main St, Portland, OR 97232", "97232"], ["Portland 97232-1234", "97232"],
  ])("finds the ZIP in %s", (text, zip) => {
    const { onSearch, type, submit } = setup();
    type(text);
    submit();
    expect(onSearch).toHaveBeenCalledWith(zip, 1);
  });

  it("never sends an email or an address that found nothing", () => {
    const { type, submit } = setup();
    for (const text of ["ann@example.com", "12 Nowhere Rd", "Gotham"]) {
      type(text);
      submit();
    }
    expect(toast).toHaveBeenCalledTimes(3);
    const terms = (window.dataLayer as { event?: string; search_term?: string }[])
      .filter(e => e.event === "search").map(e => e.search_term);
    expect(terms.slice(-3)).toEqual([undefined, undefined, "Gotham"]);
  });

  it.each([["97232", "zip"], ["hoboken", "place"]])("holds an early search for %s and runs it once", (text, kind) => {
    const { onSearch, onPlaceSearch, type, submit, arrive } = setup(null);
    type(text);
    submit();
    expect(screen.getByRole("button", { name: "Search" })).toHaveAttribute("aria-busy", "true");
    arrive();
    arrive();
    if (kind === "zip") expect(onSearch.mock.calls).toEqual([["97232", 1]]);
    else expect(onPlaceSearch.mock.calls).toEqual([[expect.objectContaining({ name: "Hoboken, NJ" })]]);
    expect(screen.getByRole("button", { name: "Search" })).toHaveAttribute("aria-busy", "false");
  });

  it("drops the held search when the text changes", () => {
    const { onSearch, type, submit, arrive } = setup(null);
    type("97232");
    submit();
    type("9723");
    arrive();
    expect(onSearch).not.toHaveBeenCalled();
  });
});
