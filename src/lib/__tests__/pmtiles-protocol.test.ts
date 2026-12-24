import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { RequestParameters } from "maplibre-gl";
import { HeaderPrefixSource, shareTileFetches } from "../pmtiles-protocol";

const tile: RequestParameters = { url: "pmtiles://t/4/3/5", type: "arrayBuffer" };

afterEach(() => vi.restoreAllMocks());

describe("HeaderPrefixSource", () => {
  it.each([undefined, '"archive"'])("reuses the first leaf with ETag %s", async (etag) => {
    const prefix = new Uint8Array(16_384);
    prefix[906] = 19;
    const options = { status: 206, headers: etag ? { ETag: etag } : undefined };
    const fetchRange = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(prefix, options))
      .mockResolvedValueOnce(new Response(new Uint8Array(32), options));
    const source = new HeaderPrefixSource("https://example.com/zips.pmtiles");
    await source.getBytes(0, 16_384);
    const leaf = await source.getBytes(906, 9001, undefined, etag);
    expect(leaf.data.byteLength).toBe(9001);
    expect(new Uint8Array(leaf.data)[0]).toBe(19);
    expect(fetchRange).toHaveBeenCalledTimes(1);
    await source.getBytes(16_380, 32, undefined, etag);
    expect(fetchRange).toHaveBeenCalledTimes(2);
  });
});

function deferredLoad() {
  // pmtiles resolves with a Uint8Array, not an ArrayBuffer.
  const calls: { controller: AbortController; resolve: (b: Uint8Array) => void }[] = [];
  const load = vi.fn((_p: RequestParameters, controller: AbortController) =>
    new Promise<{ data: Uint8Array }>((resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      calls.push({ controller, resolve: (data) => resolve({ data }) });
    }));
  return { load, calls };
}

describe("shareTileFetches", () => {
  let fixture: ReturnType<typeof deferredLoad>;
  let fetchTile: ReturnType<typeof shareTileFetches>;

  beforeEach(() => {
    fixture = deferredLoad();
    fetchTile = shareTileFetches(fixture.load);
  });

  it("fetches a tile once for two sources and gives each its own bytes", async () => {
    const a = fetchTile(tile, new AbortController());
    const b = fetchTile(tile, new AbortController());
    fixture.calls[0].resolve(new Uint8Array([1, 2, 3]));
    const [ra, rb] = await Promise.all([a, b]);
    expect(fixture.load).toHaveBeenCalledTimes(1);
    const da = ra.data as Uint8Array;
    const db = rb.data as Uint8Array;
    expect(da.buffer).not.toBe(db.buffer);
    // MapLibre transfers each caller's buffer to a worker.
    structuredClone(da.buffer, { transfer: [da.buffer] });
    expect(db).toEqual(new Uint8Array([1, 2, 3]));
  });

  it.each([false, true])("aborts the shared fetch only when both callers abort (%s)", async both => {
    const a = new AbortController();
    const b = new AbortController();
    const first = fetchTile(tile, a);
    const second = fetchTile(tile, b);
    a.abort();
    expect(fixture.calls[0].controller.signal.aborted).toBe(false);
    if (both) {
      const rejected = expect(Promise.all([first, second])).rejects.toThrow("aborted");
      b.abort();
      expect(fixture.calls[0].controller.signal.aborted).toBe(true);
      await rejected;
      void fetchTile(tile, new AbortController());
      expect(fixture.load).toHaveBeenCalledTimes(2);
    } else {
      fixture.calls[0].resolve(new Uint8Array(4));
      await expect(second).resolves.toBeDefined();
      await first;
    }
  });

  it("does not share TileJSON requests", () => {
    const json = { url: "pmtiles://t", type: "json" } as const;
    void fetchTile(json, new AbortController());
    void fetchTile(json, new AbortController());
    expect(fixture.load).toHaveBeenCalledTimes(2);
  });
});
