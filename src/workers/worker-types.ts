import type { transposeSnapshot } from "@/lib/snapshot";

export interface WorkerMessage {
  id: string;
  type: "LOAD_SNAPSHOT";
  data: LoadSnapshotRequest;
}

export interface LoadSnapshotRequest {
  url: string;
  timeout: number;
}

// The decoder returns the small header and one transferable buffer per column.
export type SnapshotReadyResponse = ReturnType<typeof transposeSnapshot> & { bytes: number };

export interface ProgressData {
  phase: string;
  processed?: number;
  total?: number;
}
