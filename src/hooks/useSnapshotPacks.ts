import { useEffect, useRef, useState } from "react";
import { dataUrl } from "@/lib/data-url";
import { setHistoryRelease } from "@/lib/history";
import type { Manifest } from "@/lib/manifest";
import { markOnce } from "@/lib/perf";
import { PACK_COLUMNS } from "@/lib/snapshot-packs";
import { ZipTable } from "@/lib/zip-table";
import type { SnapshotPackHeader } from "@/lib/snapshot";
import type { SnapshotReadyResponse } from "@/workers/worker-types";
import { useDataWorker } from "./useDataWorker";

interface LoadedSnapshot {
  release: string;
  store: ZipTable;
  complete: boolean;
}

type Update = (visible: boolean, started: boolean, switched: boolean, metric: string) => void;
const PACK_NAMES = Object.keys(PACK_COLUMNS);

export function useSnapshotPacks(
  manifest: Manifest | null, metric: string, visible: boolean, started: boolean, attempt: number,
) {
  const { processData, isLoading, progress } = useDataWorker();
  const [loadedCore, setLoadedCore] = useState<{ release: string; table: ZipTable } | null>(null);
  const [loaded, setLoaded] = useState<LoadedSnapshot | null>(null);
  const [detailsError, setDetailsError] = useState(false);
  const update = useRef<Update>();
  const lastMetric = useRef(metric);
  const switched = useRef(false);
  const release = manifest?.release_id ?? manifest?.generated_utc;

  useEffect(() => {
    if (!manifest) return;
    const source = manifest;
    const release = source.release_id ?? source.generated_utc;
    let alive = true, shown = false, start = false, metricChanged = false;
    let currentMetric = "";
    let core: ZipTable | null = null;
    let table: ZipTable | null = null;
    let published: ZipTable | null = null;
    let complete = false, needsFallback = !source.release_id, fallingBack = false;
    const requested = new Set<string>();
    const pending = new Map<string, { header: SnapshotPackHeader; buffers: SnapshotReadyResponse["buffers"] }>();
    let merged = 0;
    setDetailsError(false);

    function setCore(next: ZipTable) {
      core = next;
      setHistoryRelease(source);
      setLoadedCore({ release, table: next });
    }

    function publish() {
      if (!core || !table || table === published) return;
      if (!published) {
        if (!complete && !table.hasMetricPack(currentMetric)) return;
        markOnce("data:storeReady");
      }
      published = table;
      setLoaded({ release, store: table, complete });
    }

    async function fallback() {
      fallingBack = true;
      try {
        const { header, buffers } = await processData(
          { type: "LOAD_SNAPSHOT", data: { url: dataUrl(source.assets.snapshot) } },
          { retries: 2 },
        );
        if (!alive) return;
        if (!("z" in header) || (source.release_id
          ? header.release_id !== source.release_id
          : header.built_utc !== source.generated_utc)) {
          throw new Error("Data release changed. Reload to use the latest release.");
        }
        table = ZipTable.from(header, buffers);
        setCore(table);
        complete = true;
        publish();
      } catch (error) {
        if (!alive) return;
        console.error("[HousingDashboard] Failed to load housing data:", error);
        setDetailsError(true);
      }
    }

    async function request(name: string) {
      if (requested.has(name)) return;
      requested.add(name);
      try {
        const url = dataUrl(`releases/${source.release_id}/pack-${name}.json`);
        const { header, buffers } = await processData({ type: "LOAD_SNAPSHOT", data: { url } });
        if (!alive || needsFallback) return;
        const columns = PACK_COLUMNS[name];
        if (header.release_id !== source.release_id || header.f.length !== columns.length ||
          !columns.every(column => header.f.includes(column))) {
          throw new Error(`Snapshot pack ${name} does not match the expected release or columns`);
        }
        if (name === "core" && "z" in header) {
          table = ZipTable.from(header, buffers);
          setCore(table);
          merged++;
        } else if (name !== "core" && !("z" in header)) {
          pending.set(name, { header, buffers });
        } else {
          throw new Error(`Snapshot pack ${name} has an invalid ZIP index`);
        }
        if (table) {
          for (const pack of pending.values()) {
            table = table.merge(pack.header, pack.buffers);
            merged++;
          }
          pending.clear();
        }
        complete = merged === PACK_NAMES.length;
        publish();
      } catch {
        if (!alive) return;
        needsFallback = true;
        pending.clear();
      }
      advance();
    }

    function advance() {
      if (!shown || complete || !(start || metricChanged)) return;
      if (needsFallback) {
        if (!fallingBack) void fallback();
        return;
      }
      if (start) void request("core");
      void request(currentMetric);
      if (start && table?.hasMetricPack(currentMetric)) {
        publish();
        for (const name of PACK_NAMES) void request(name);
      }
    }

    update.current = (visible, started, switched, metric) => {
      shown = visible;
      start = started;
      metricChanged = switched;
      currentMetric = metric;
      advance();
    };
    return () => { alive = false; update.current = undefined; };
  }, [manifest, attempt, processData]);

  useEffect(() => {
    if (lastMetric.current !== metric) switched.current = true;
    lastMetric.current = metric;
    update.current?.(visible, started, switched.current, metric);
  }, [manifest, attempt, metric, visible, started]);

  const current = loaded?.release === release ? loaded : null;
  return { store: current?.store ?? null, core: loadedCore?.release === release ? loadedCore?.table ?? null : null,
    complete: current?.complete ?? false, detailsError, isLoading, progress };
}
