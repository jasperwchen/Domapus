import { act, fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileBottomSheet } from "../MobileBottomSheet";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function sheetFixture(children: React.ReactNode = "Details") {
  const onClose = vi.fn();
  const onExited = vi.fn();
  const sheet = (isOpen: boolean) => (
    <MobileBottomSheet isOpen={isOpen} onClose={onClose} onExited={onExited}>{children}</MobileBottomSheet>
  );
  const view = render(sheet(true));
  act(() => vi.advanceTimersByTime(50));
  return { ...view, onClose, onExited, close: () => view.rerender(sheet(false)) };
}

describe("close animation", () => {
  it("keeps details nonmodal and closes with Escape without stealing focus from search", () => {
    const onClose = vi.fn();
    const { rerender } = render(<>
      <input aria-label="Search ZIP" />
      <MobileBottomSheet isOpen onClose={onClose}>Details</MobileBottomSheet>
    </>);
    act(() => vi.advanceTimersByTime(50));
    const sheet = screen.getByRole("dialog", { name: "ZIP details" });
    expect(sheet).not.toHaveAttribute("aria-modal", "true");
    expect(sheet).toHaveFocus();
    const search = screen.getByRole("textbox");
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    rerender(<>
      <input aria-label="Search ZIP" />
      <MobileBottomSheet isOpen={false} onClose={onClose}>Details</MobileBottomSheet>
    </>);
    act(() => vi.advanceTimersByTime(300));
    expect(search).toHaveFocus();
  });

  it.each(["unmount", "close animation"])("returns focus to the opener after %s", how => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { unmount, close } = sheetFixture();
    expect(screen.getByRole("dialog")).toHaveFocus();
    if (how === "unmount") unmount();
    else {
      close();
      act(() => vi.advanceTimersByTime(300));
    }
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("calls onExited after the close animation, not when close starts", () => {
    const { onExited, close } = sheetFixture(<div>ZIP 30309 details</div>);
    expect(screen.getByText("ZIP 30309 details")).toBeVisible();
    close();
    expect(onExited).not.toHaveBeenCalled();
    expect(screen.getByText("ZIP 30309 details")).toBeVisible();

    act(() => vi.advanceTimersByTime(300));
    expect(onExited).toHaveBeenCalledOnce();
    expect(screen.queryByText("ZIP 30309 details")).toBeNull();
  });
});

describe("sheet drag velocity", () => {
  beforeEach(() => vi.setSystemTime(0));

  it.each([
    { movementMs: 500, pauseMs: 10, end: "pointerup", closes: false },
    { movementMs: 20, pauseMs: 150, end: "pointerup", closes: false },
    { movementMs: 20, pauseMs: 1, end: "pointercancel", closes: false },
    { movementMs: 20, pauseMs: 1, end: "pointerup", closes: true },
  ])("snaps using the recent gesture: %j", ({ movementMs, pauseMs, end, closes }) => {
    const { onClose } = sheetFixture();
    const handle = screen.getByRole("dialog").querySelector(".touch-none")!;
    Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
    const pointer = (type: string, y: number) => fireEvent(handle,
      new MouseEvent(type, { bubbles: true, clientY: y, button: 0 }));
    pointer("pointerdown", 400);
    act(() => vi.advanceTimersByTime(movementMs));
    pointer("pointermove", 430);
    act(() => vi.advanceTimersByTime(pauseMs));
    pointer(end, 430);
    expect(onClose).toHaveBeenCalledTimes(closes ? 1 : 0);
    if (!closes) expect(screen.getByRole("button", { name: "Expand details" })).toBeVisible();
  });
});
