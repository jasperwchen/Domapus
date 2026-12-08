import golden from "../../tests/golden/snapshot_50.json";
import type { SnapshotPayload } from "@/lib/snapshot";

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
