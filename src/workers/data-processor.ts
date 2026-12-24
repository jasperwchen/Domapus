// Parse the snapshot (full or packed) and transfer its typed columns.

import { isSnapshotPayload, transposeSnapshot } from "../lib/snapshot";
import type { WorkerMessage } from "./worker-types";

self.onmessage = async (e: MessageEvent<WorkerMessage>) => {
  const { id, type, data } = e.data;

  try {
    if (type !== "LOAD_SNAPSHOT") throw new Error(`unknown worker request ${type}`);
    self.postMessage({ type: "PROGRESS", id, data: { phase: "Fetching market data..." } });
    const response = await fetch(data.url, { signal: AbortSignal.timeout(data.timeout) });
    if (!response.ok) throw new Error(`Failed to load ${data.url} (${response.status})`);
    const buffer = await response.arrayBuffer();

    const text = new TextDecoder().decode(buffer);
    if (text.startsWith("version https://git-lfs.github.com")) {
      throw new Error("Data file not available. The server returned a Git LFS placeholder instead of the actual data.");
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown error";
      throw new Error(`JSON parse error: the data file looks corrupt or truncated (${msg})`);
    }

    if (!isSnapshotPayload(payload)) throw new Error("Invalid data format: expected a domapus-snapshot envelope");

    const columns = transposeSnapshot(payload, (j) => {
      if (j % 8 === 0) self.postMessage({
        type: "PROGRESS", id,
        data: { phase: "Building columns...", processed: j, total: payload.f.length },
      });
    });

    // Worker postMessage transfers ownership of the typed buffers without copying them.
    (self as unknown as Pick<Worker, "postMessage">).postMessage(
      { type: "SNAPSHOT_READY", id, data: { ...columns, bytes: buffer.byteLength } },
      Object.values(columns.buffers),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    self.postMessage({ type: "ERROR", id, error: `Worker ${type || "UNKNOWN"} error: ${msg}` });
  }
};
