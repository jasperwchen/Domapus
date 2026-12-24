import golden from "../../tests/golden/snapshot_50.json";
import { transposeSnapshot, type SnapshotPayload, type SnapshotPackPayload } from "@/lib/snapshot";
import { cutSnapshotPacks } from "@/lib/snapshot-packs";
import { ZipTable } from "@/lib/zip-table";

export const snapshot: SnapshotPayload = {
  ...golden,
  format: "domapus-snapshot",
  release_id: "a".repeat(64),
  built_utc: "live",
  period_start: "2026-06-01",
  period_end: "2026-08-31",
  zhvi_month: "2026-08",
  frequency: "Rolling 3 Months",
  vintage: "",
  classing: {},
};

export const makeSnapshotPacks = () => cutSnapshotPacks(snapshot);

export function transposePack(payload: SnapshotPayload | SnapshotPackPayload) {
  const { header, buffers } = transposeSnapshot(payload);
  if ("z" in header) throw Error("Only core should have a ZIP index");
  return { header, buffers };
}

export function snapshotStore(payload: SnapshotPayload | SnapshotPackPayload = snapshot): ZipTable {
  const { header, buffers } = transposeSnapshot(payload);
  if (!("z" in header)) throw Error("Full snapshot has no ZIP index");
  return ZipTable.from(header, buffers);
}
