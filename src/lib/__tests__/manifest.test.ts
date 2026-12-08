import { afterEach, describe, expect, it, vi } from "vitest";
import { boot, fetchPaint, type Manifest } from "../manifest";

function manifest(file: string): Manifest {
  return {
    generated_utc: "", classes: 14,
    redfin: { period_end: null, period_begin: null, vintage: "" },
    zhvi: { period_end: null },
    assets: {
      snapshot: "zip-data.json",
      paint: { zhvi: { file, bytes: 100_000, sha256: "", zips_set: 1, max_byte: 1, fade_exempt: false } },
    },
    classing: {},
    noise: { K: 0, rankable_rse: 0, rankable_n_implied: 0, rankable_zips: 0, reporting_zips: 0, tiers: {} },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchPaint", () => {
  it("shares in-flight and completed requests for the same file", async () => {
    const mf = manifest("paint/shared.u8");
    const buffer = new ArrayBuffer(100_000);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => buffer });
    vi.stubGlobal("fetch", fetchMock);

    const first = fetchPaint(mf, "zhvi");
    expect(fetchPaint(mf, "zhvi")).toBe(first);
    expect(await first).toBe(buffer);
    expect(await fetchPaint(manifest("paint/shared.u8"), "zhvi")).toBe(buffer);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("retries a failed request for the same file", async () => {
    const mf = manifest("paint/retry.u8");
    const buffer = new ArrayBuffer(100_000);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => buffer });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchPaint(mf, "zhvi")).rejects.toThrow("paint/retry.u8 returned 404");
    expect(await fetchPaint(mf, "zhvi")).toBe(buffer);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refetches if the last response had a short body", async () => {
    const mf = manifest("paint/short.u8");
    const short = new ArrayBuffer(1);
    const buffer = new ArrayBuffer(100_000);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => short })
      .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => buffer });
    vi.stubGlobal("fetch", fetchMock);

    expect(await fetchPaint(mf, "zhvi")).toBe(short);
    expect(await fetchPaint(mf, "zhvi")).toBe(buffer);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reuses the boot paint buffer", async () => {
    const mf = manifest("paint/boot.u8");
    const paint = new ArrayBuffer(100_000);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("__domapusBoot", Promise.resolve({ manifest: mf, paint, metric: "zhvi" }));

    await boot();
    expect(await fetchPaint(mf, "zhvi")).toBe(paint);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
