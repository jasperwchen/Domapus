import type { Map } from "maplibre-gl";

export function captureMapCanvas(map: Map): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    let settled = false;

    function finish(result: HTMLCanvasElement | Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      map.off("idle", capture);
      map.off("render", onRender);
      map.off("error", onError);
      map.off("remove", onRemove);
      if (result instanceof Error) reject(result);
      else resolve(result);
    }
    const onError = () => finish(new Error("The map failed during capture. Retry the export."));
    const onRemove = () => finish(new Error("The map was removed during capture."));
    const timeoutId = setTimeout(() => finish(new Error("Map capture timed out")), 10_000);

    function onRender() {
      if (settled) return;
      try {
        finish(map.getCanvas());
      } catch (error) {
        finish(error instanceof Error ? error : new Error("Map capture failed"));
      }
    }
    function capture() {
      if (settled) return;
      map.off("idle", capture);
      map.on("render", onRender);
      map.triggerRepaint();
    }

    // Layout changes invalidate loaded(), so wait for symbol placement before the final frame.
    map.on("error", onError);
    map.on("remove", onRemove);
    if (map.loaded() && map.isStyleLoaded()) capture();
    else map.on("idle", capture);
  });
}
