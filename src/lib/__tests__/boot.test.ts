// @vitest-environment node
import { inlineScript } from "@/test/inline-script";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const script = inlineScript("index.html", "__domapusBoot")
  .replace(/%VITE_DATA_BASE%/g, "./data/")
  .replace(/%VITE_PAINT_MAP%/g, '{"zhvi":"paint/current.u8"}');

const manifestWith = (file: string) => ({ assets: { paint: { zhvi: { file } } } });

function start(fetch: unknown, pathname = "/") {
  const window: { __domapusBoot?: Promise<unknown>; __domapusManifest?: Promise<unknown> } = {};
  runInNewContext(script, {
    window, fetch, URL, URLSearchParams, document: { baseURI: "https://example.com/" },
    location: { search: "", pathname },
    AbortSignal: { timeout(ms: number) {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    } },
  });
  return window;
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("rejects a boot manifest naming a different paint file", async () => {
  const window = start(vi.fn(async () => ({ ok: true,
    json: async () => manifestWith("paint/new.u8"),
    arrayBuffer: async () => new ArrayBuffer(1),
  })));
  expect(await window.__domapusBoot).toBeNull();
});

it("bounds stalled paint and manifest requests", async () => {
  const fetch = vi.fn((_url, { signal }: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(Error("timeout")))));
  const window = start(fetch);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "https://example.com/data/manifest.json", "https://example.com/data/paint/current.u8",
  ]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await window.__domapusBoot).toBeNull();
  expect(await window.__domapusManifest).toBeNull();
});

it("makes the manifest available before the paint is ready", async () => {
  const manifest = manifestWith("paint/current.u8");
  const window = start(vi.fn((url: string) => url.endsWith("manifest.json")
    ? Promise.resolve({ ok: true, json: async () => manifest })
    : new Promise(() => {})));
  expect(await window.__domapusManifest).toBe(manifest);
});

it("skips the map boot on methodology", async () => {
  const fetch = vi.fn();
  const window = start(fetch, "/Domapus/methodology/");
  expect(await window.__domapusBoot).toBeNull();
  expect(await window.__domapusManifest).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
