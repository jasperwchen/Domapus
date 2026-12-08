import { useState, useEffect, useRef, useCallback } from "react";
import DataProcessorWorker from "@/workers/data-processor.ts?worker";
import { trackError } from "@/lib/analytics";
import type { WorkerMessage, SnapshotReadyResponse, ProgressData } from "@/workers/worker-types";

interface PendingRequest {
  resolve: (value: SnapshotReadyResponse) => void;
  reject: (error: Error) => void;
}

const IDLE: ProgressData = { phase: "" };

export function useDataWorker() {
  const workerRef = useRef<Worker | null>(null);
  const requestsRef = useRef(new Map<string, PendingRequest>());
  const sequence = useRef(0);
  const [progress, setProgress] = useState<ProgressData>(IDLE);
  const [isLoading, setIsLoading] = useState(false);

  const getWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;
    const worker = new DataProcessorWorker();
    workerRef.current = worker;
    worker.onmessage = ({ data: { id, type, data, error } }: MessageEvent) => {
      const pending = requestsRef.current.get(id);
      if (!pending) return;
      if (type === "PROGRESS") setProgress(data as ProgressData);
      else if (type === "ERROR") pending.reject(new Error(error));
      else pending.resolve(data as SnapshotReadyResponse);
    };
    worker.onerror = (err) => {
      trackError("worker_unhandled_error", err.message);
      requestsRef.current.forEach(request => request.reject(new Error(err.message)));
      worker.terminate();
      workerRef.current = null;
    };
    return worker;
  }, []);

  useEffect(() => {
    const requests = requestsRef.current;
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      const pending = [...requests.values()];
      requests.clear();
      pending.forEach(request => request.reject(new Error("Snapshot loader unmounted")));
    };
  }, []);

  const processData = useCallback(async (message: Omit<WorkerMessage, "id" | "data"> & { data: { url: string } },
    { timeout = 120_000, retries = 0 } = {}): Promise<SnapshotReadyResponse> => {
    const worker = getWorker();
    const request = () => new Promise<SnapshotReadyResponse>((resolve, reject) => {
      const id = String(++sequence.current);
      const requests = requestsRef.current;
      const finish = () => {
        clearTimeout(timer);
        if (requests.delete(id) && !requests.size) {
          setProgress(IDLE);
          setIsLoading(false);
        }
      };
      const pending: PendingRequest = {
        resolve: (data) => { finish(); resolve(data); },
        reject: (error) => { finish(); reject(error); },
      };
      const timer = setTimeout(() => pending.reject(new Error("Snapshot request timed out")), timeout);
      requests.set(id, pending);
      setIsLoading(true);
      try {
        worker.postMessage({ id, ...message, data: { ...message.data, timeout } });
      } catch (err) {
        pending.reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    for (let attempt = 0; ; attempt++) {
      try {
        return await request();
      } catch (err) {
        if (attempt >= retries || !(err instanceof Error) || !/fetch|network/i.test(err.message)) throw err;
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
        if (workerRef.current !== worker) throw err;
      }
    }
  }, [getWorker]);

  return { processData, isLoading, progress };
}
