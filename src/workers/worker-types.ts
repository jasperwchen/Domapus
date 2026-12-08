import type { SnapshotHeader, SnapshotPackHeader } from "@/lib/snapshot";

export interface WorkerMessage {
  id: string;
  type: "LOAD_SNAPSHOT";
  data: LoadSnapshotRequest;
}

export interface LoadSnapshotRequest {
  url: string;
  timeout: number;
}

export interface SnapshotReadyResponse {
  /** Dicts, scales, breaks and the ZIP list. Small, structured-cloned. */
  header: SnapshotHeader | SnapshotPackHeader;
  /** One Int32Array buffer per column, TRANSFERRED — zero copies. */
  buffers: Record<string, ArrayBuffer>;
  bytes: number;
}

export interface ProgressData {
  phase: string;
  processed?: number;
  total?: number;
}
