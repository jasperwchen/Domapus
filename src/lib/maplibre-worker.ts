import { setWorkerUrl } from "maplibre-gl";
// Plain ?url omits the worker's shared module in production, leaving vector tiles blank.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(workerUrl);
