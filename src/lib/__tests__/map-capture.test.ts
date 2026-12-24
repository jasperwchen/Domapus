import { afterEach, describe, expect, it, vi } from "vitest";
import { captureMapCanvas } from "../map-capture";
import { FakeMap } from "@/test/fake-map";

afterEach(() => vi.useRealTimers());

describe("map capture", () => {
  it.each([
    ["timeout", "timed out"],
    ["error", "failed during capture"],
    ["remove", "removed during capture"],
  ])("rejects on %s and removes all listeners", async (event, message) => {
    vi.useFakeTimers();
    const map = new FakeMap();
    const assertion = expect(captureMapCanvas(map as never)).rejects.toThrow(message);
    if (event === "timeout") await vi.advanceTimersByTimeAsync(10_000);
    else map.emit(event);
    await assertion;
    expect(map.listenerCount()).toBe(0);
  });

  it("captures only after the render", async () => {
    const map = new FakeMap();
    const promise = captureMapCanvas(map as never);
    map.emit("render");
    expect(await promise).toBeInstanceOf(HTMLCanvasElement);
    expect(map.listenerCount()).toBe(0);
  });
});
