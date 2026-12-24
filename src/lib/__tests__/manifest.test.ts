import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const buffer = new ArrayBuffer(100_000);
const body = (value: ArrayBuffer = buffer) => ({ ok: true, arrayBuffer: async () => value });
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fetchPaint", () => {
  it("shares in-flight and completed requests for the same file", async () => {
    const mf = manifest("paint/shared.u8");
    fetchMock.mockResolvedValue(body());

    const first = fetchPaint(mf, "zhvi");
    expect(fetchPaint(mf, "zhvi")).toBe(first);
    expect(await first).toBe(buffer);
    expect(await fetchPaint(manifest("paint/shared.u8"), "zhvi")).toBe(buffer);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  const short = new ArrayBuffer(1);
  it.each([
    {
      file: "paint/retry.u8", response: { ok: false, status: 404 },
      check: (request: Promise<ArrayBuffer>) =>
        expect(request).rejects.toThrow("paint/retry.u8 returned 404"),
    },
    {
      file: "paint/short.u8", response: body(short),
      check: (request: Promise<ArrayBuffer>) => expect(request).resolves.toBe(short),
    },
  ])("retries $file after a failed or short response", async ({ file, response, check }) => {
    const mf = manifest(file);
    fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(body());
    await check(fetchPaint(mf, "zhvi"));
    expect(await fetchPaint(mf, "zhvi")).toBe(buffer);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reuses the boot paint buffer", async () => {
    const mf = manifest("paint/boot.u8");
    vi.stubGlobal("__domapusBoot", Promise.resolve({ manifest: mf, paint: buffer, metric: "zhvi" }));

    await boot();
    expect(await fetchPaint(mf, "zhvi")).toBe(buffer);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
