// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const html = readFileSync("index.html", "utf8");
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(match => match[1]).find(source => source.includes("__domapusBoot"))!
  .replace(/%VITE_DATA_BASE%/g, "./data/")
  .replace(/%VITE_PAINT_MAP%/g, '{"zhvi":"paint/current.u8"}');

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
afterEach(() => vi.useRealTimers());

it("rejects a boot manifest naming a different paint file", async () => {
  vi.useFakeTimers();
  const window = start(vi.fn(async () => ({ ok: true,
    json: async () => ({ assets: { paint: { zhvi: { file: "paint/new.u8" } } } }),
    arrayBuffer: async () => new ArrayBuffer(1),
  })));
  expect(await window.__domapusBoot).toBeNull();
});

it("bounds stalled paint and manifest requests", async () => {
  vi.useFakeTimers();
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
  const manifest = { assets: { paint: { zhvi: { file: "paint/current.u8" } } } };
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
