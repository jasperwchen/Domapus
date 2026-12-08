import { describe, expect, it } from "vitest";
import { snapshot } from "@/test/packed-snapshot";
import { PAINTED_METRICS } from "../metrics";
import { buildMetroIndex } from "../metros";
import { transposeSnapshot } from "../snapshot";
import { cutSnapshotPacks } from "../snapshot-packs";
import { ZipTable } from "../zip-table";

const packs = cutSnapshotPacks(snapshot);
const core = transposeSnapshot(packs.core);
if (!("z" in core.header)) throw Error("Core has no ZIP index");
const base = ZipTable.from(core.header, core.buffers);

describe("ZipTable packs", () => {
  it.each(Object.keys(PAINTED_METRICS))("merges %s by row with the same values as the full snapshot", metric => {
    const { header, buffers } = transposeSnapshot(packs[metric]);
    if ("z" in header) throw Error("Only core should have a ZIP index");
    const merged = base.merge(header, buffers);
    const full = transposeSnapshot(snapshot);
    if (!("z" in full.header)) throw Error("Full snapshot has no ZIP index");
    const table = ZipTable.from(full.header, full.buffers);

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
    const { header, buffers } = transposeSnapshot({ ...packs.zhvi, release_id: "b".repeat(64) });
    if ("z" in header) throw Error("Only core should have a ZIP index");
    expect(() => base.merge(header, buffers)).toThrow(/release does not match/);
    expect(base.hasColumn("zhvi")).toBe(false);
  });
});
