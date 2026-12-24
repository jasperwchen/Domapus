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

type Options = { visible: boolean; started: boolean; switched: boolean; metric: string };
const PACK_NAMES = Object.keys(PACK_COLUMNS);

export function useSnapshotPacks(
  manifest: Manifest | null, metric: string, visible: boolean, started: boolean, attempt: number,
) {
  const { processData, isLoading, progress } = useDataWorker();
  const [loadedCore, setLoadedCore] = useState<{ release: string; table: ZipTable } | null>(null);
  const [loaded, setLoaded] = useState<LoadedSnapshot | null>(null);
  const [detailsError, setDetailsError] = useState(false);
  const update = useRef<(options: Options) => void>();
  const lastMetric = useRef(metric);
  const switched = useRef(false);
  const release = manifest?.release_id ?? manifest?.generated_utc;

  useEffect(() => {
    if (!manifest) return;
    const source = manifest;
    const release = source.release_id ?? source.generated_utc;
    let alive = true;
    let options: Options = { visible: false, started: false, switched: false, metric: "" };
    let table: ZipTable | null = null;
    let published: ZipTable | null = null;
    let fallbackState: "needed" | "started" | null = source.release_id ? null : "needed";
    const requested = new Set<string>();
    const pending: { header: SnapshotPackHeader; buffers: SnapshotReadyResponse["buffers"] }[] = [];
    let remaining = PACK_NAMES.length;
    setDetailsError(false);

    function setCore(next: ZipTable) {
      setHistoryRelease(source);
      setLoadedCore({ release, table: next });
    }

    function publish() {
      if (!table || table === published) return;
      if (!published) {
        if (remaining && !table.hasMetricPack(options.metric)) return;
        markOnce("data:storeReady");
      }
      published = table;
      setLoaded({ release, store: table, complete: remaining === 0 });
    }

    async function fallback() {
      fallbackState = "started";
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
        remaining = 0;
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
        if (!alive || fallbackState) return;
        const columns = PACK_COLUMNS[name];
        if (header.release_id !== source.release_id || header.f.length !== columns.length ||
          !columns.every(column => header.f.includes(column))) {
          throw new Error(`Snapshot pack ${name} does not match the expected release or columns`);
        }
        if (name === "core" && "z" in header) {
          table = ZipTable.from(header, buffers);
          setCore(table);
          remaining--;
        } else if (name !== "core" && !("z" in header)) {
          pending.push({ header, buffers });
        } else {
          throw new Error(`Snapshot pack ${name} has an invalid ZIP index`);
        }
        if (table) {
          for (const pack of pending) {
            table = table.merge(pack.header, pack.buffers);
            remaining--;
          }
          pending.length = 0;
        }
        publish();
      } catch {
        if (!alive) return;
        fallbackState ??= "needed";
        pending.length = 0;
      }
      advance();
    }

    function advance() {
      const { visible, started, switched, metric } = options;
      if (!visible || !remaining || !(started || switched)) return;
      if (fallbackState) {
        if (fallbackState === "needed") void fallback();
        return;
      }
      if (started) void request("core");
      void request(metric);
      if (started && table?.hasMetricPack(metric)) {
        publish();
        for (const name of PACK_NAMES) void request(name);
      }
    }

    update.current = next => {
      options = next;
      advance();
    };
    return () => { alive = false; update.current = undefined; };
  }, [manifest, attempt, processData]);

  useEffect(() => {
    if (lastMetric.current !== metric) switched.current = true;
    lastMetric.current = metric;
    update.current?.({ visible, started, switched: switched.current, metric });
  }, [manifest, attempt, metric, visible, started]);

  const current = loaded?.release === release ? loaded : null;
  return { store: current?.store ?? null, core: loadedCore?.release === release ? loadedCore?.table ?? null : null,
    complete: current?.complete ?? false, detailsError, isLoading, progress };
}
