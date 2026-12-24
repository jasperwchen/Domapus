import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SearchBox } from "../SearchBox";

function setup(onMetroSearch?: (metro: string | null) => void, metros?: readonly string[]) {
  const onSearch = vi.fn();
  render(<SearchBox onSearch={onSearch} onMetroSearch={onMetroSearch} metros={metros} />);
  const input = screen.getByRole("combobox") as HTMLInputElement;
  const type = (value: string) => fireEvent.change(input, { target: { value } });
  return { onSearch, input, type };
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

  it("suggests metros for text, picks one, and clears it when emptied", () => {
    const onMetroSearch = vi.fn();
    const { onSearch, input, type } = setup(onMetroSearch, ["New York, NY", "Denver, CO", "Dover, DE"]);
    type("de");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Denver, CO", "Dover, DE"]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.submit(input.closest("form")!);
    expect(onMetroSearch).toHaveBeenLastCalledWith("Dover, DE");
    expect(onSearch).not.toHaveBeenCalled();
    type("");
    expect(onMetroSearch).toHaveBeenLastCalledWith(null);
  });
});
