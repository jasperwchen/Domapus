import { describe, expect, it } from "vitest";
import { makeSnapshotPacks, snapshotStore, transposePack } from "@/test/packed-snapshot";
import { PAINTED_METRICS } from "../metrics";
import { buildMetroIndex } from "../metros";

const packs = makeSnapshotPacks();
const base = snapshotStore(packs.core);
const table = snapshotStore();

describe("ZipTable packs", () => {
  it.each(Object.keys(PAINTED_METRICS))("merges %s by row with the same values as the full snapshot", metric => {
    const { header, buffers } = transposePack(packs[metric]);
    const merged = base.merge(header, buffers);

    expect(merged).not.toBe(base);
    expect(merged.zips).toBe(base.zips);
    expect(merged.hasMetricPack(metric)).toBe(true);
    expect(base.hasMetricPack(metric)).toBe(false);
    for (const field of header.f) {
      expect(base.hasColumn(field)).toBe(false);
      expect(merged.hasColumn(field)).toBe(true);
    }
    for (const zip of merged.zips) {
      const row = merged.get(zip)!;
      const expected = table.get(zip)!;
      expect(row).toEqual(Object.fromEntries(Object.keys(row).map(key => [key, expected[key as keyof typeof row]])));
    }
    expect(buildMetroIndex(base).names).toEqual(buildMetroIndex(table).names);
  });

  it("refuses a different release and leaves the original table intact", () => {
    const { header, buffers } = transposePack({ ...packs.zhvi, release_id: "b".repeat(64) });
    expect(() => base.merge(header, buffers)).toThrow(/release does not match/);
    expect(base.hasColumn("zhvi")).toBe(false);
  });
});
