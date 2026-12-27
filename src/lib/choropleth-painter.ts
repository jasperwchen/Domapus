import type * as maplibregl from "maplibre-gl";
import { CHOROPLETH_COLORS, NO_DATA_COLOR } from "./choropleth";
import type { ClassSource } from "./class-source";
import { count, mark, markOnce, measure } from "./perf";

export const ZIP_SOURCE = "zips";
export const SOURCE_LAYER = "us_zip_codes";
export const FILL = "zips-fill";
// Feature-state writes per frame. `setFeatureState` measures 0.14 us/call, so the full set
// is ~5 ms; yielding every 8,000 used to cost a full map render per chunk (579 ms -> 8 ms).
export const CHUNK = 50_000;

export function classPaintExpression(): unknown[] {
  return [
    "match",
    ["coalesce", ["feature-state", "k"], -1],
    ...CHOROPLETH_COLORS.flatMap((c, i) => [i, c]),
    NO_DATA_COLOR,
  ];
}

// Reliability fading shifted lightness by up to 3.9 classes on this ramp.
export const FULL_OPACITY = 1;

export function classOpacityExpression(): number {
  return FULL_OPACITY;
}

export const OUTLIER_COLORS = {
  LH: "#2166AC",
  HL: "#B2182B",
} as const;

export function outlierColorExpression(): unknown[] {
  return [
    "match",
    ["get", "cls"],
    3, OUTLIER_COLORS.LH,
    4, OUTLIER_COLORS.HL,
    "rgba(0,0,0,0)",
  ];
}

// Write every ZIP each epoch. Revived tiles inherit accumulated state, even for offscreen ZIPs.
export class ChoroplethPainter {
  private epochApplied = -1;
  private cursor = 0;
  private staleZips: string[] = [];
  private frame: number | null = null;
  private src: ClassSource | null = null;
  private writes = 0;
  private onPainted?: () => void;
  private afterRender: (() => void) | null = null;
  private hasZipTile = false;
  private lastWritten = new Map<string, number>();

  constructor(private readonly map: maplibregl.Map, private readonly onFirstColour?: () => void) {
    map.on("sourcedata", this.onSourceData);
    map.on("render", this.markFirstColour);
  }

  private onSourceData = (event: maplibregl.MapSourceDataEvent): void => {
    // TileJSON can report the source loaded before any tile is ready to render.
    if (event.sourceId === ZIP_SOURCE && event.tile?.state === "loaded") this.hasZipTile = true;
  };

  private markFirstColour = (): void => {
    // State written before a tile loads is applied when it loads, so the first render with
    // both is the first coloured ZIP. queryRenderedFeatures here cost a full scan per frame.
    if (!this.lastWritten.size || !this.hasZipTile || !this.map.getLayer(FILL)) return;
    markOnce("map:firstZipColour");
    this.onFirstColour?.();
    this.stopTrackingFirstColour();
  };

  private stopTrackingFirstColour() {
    this.map.off("sourcedata", this.onSourceData);
    this.map.off("render", this.markFirstColour);
  }

  schedule(src: ClassSource, onPainted?: () => void): void {
    this.cancelRender();
    this.onPainted = onPainted;
    const complete = this.cursor >= src.zips.length + this.staleZips.length;
    if (this.src === src && src.epoch === this.epochApplied && complete) return this.awaitRender();
    this.src = src;
    if (src.epoch !== this.epochApplied) {
      this.epochApplied = src.epoch;
      this.cursor = 0;
      this.writes = 0;
      this.staleZips = [];
      mark("map:applyChoropleth:start");
      // Before the snapshot arrives, a paint table lists only ZIPs with data for its metric.
      if (this.lastWritten.size > 0) {
        const currentZips = new Set(src.zips);
        for (const [zip, k] of this.lastWritten) {
          if (k !== -1 && !currentZips.has(zip)) this.staleZips.push(zip);
        }
      }
    }
    this.queueFrame();
  }

  private queueFrame() {
    this.frame ??= requestAnimationFrame(this.pump);
  }

  dispose(): void {
    this.stopTrackingFirstColour();
    this.cancelRender();
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.src = null;
    this.staleZips = [];
    this.lastWritten.clear();
  }

  private cancelRender() {
    if (this.afterRender) this.map.off("render", this.afterRender);
    this.afterRender = null;
  }

  private awaitRender(): void {
    if (!this.onPainted) return;
    const callback = this.onPainted;
    const done = () => {
      if (this.afterRender !== done) return;
      if (!this.map.getSource(ZIP_SOURCE) || !this.map.isSourceLoaded(ZIP_SOURCE)) return;
      this.cancelRender();
      markOnce("map:allZipColour");
      callback();
    };
    this.afterRender = done;
    this.map.on("render", done);
    this.map.triggerRepaint();
  }

  private pump = () => {
    this.frame = null;
    const { map, src } = this;
    if (!src) return;
    if (!map.getLayer(FILL) || !map.getSource(ZIP_SOURCE)) return this.queueFrame();

    const zips = src.zips;
    const total = zips.length + this.staleZips.length;
    const end = Math.min(this.cursor + CHUNK, total);
    for (let i = this.cursor; i < end; i++) {
      const current = i < zips.length;
      const zip = current ? zips[i] : this.staleZips[i - zips.length];
      const k = current ? src.classOf(zip) : -1;
      if (this.lastWritten.get(zip) === k) continue;
      map.setFeatureState({ source: ZIP_SOURCE, sourceLayer: SOURCE_LAYER, id: zip }, { k });
      this.lastWritten.set(zip, k);
      this.writes++;
    }
    this.cursor = end;

    if (this.cursor < total) return this.queueFrame();
    measure("map:applyChoropleth", "map:applyChoropleth:start", {
      zoom: map.getZoom(),
      writes: this.writes,
      skipped: total - this.writes,
      epoch: this.epochApplied,
    });
    this.awaitRender();
  };
}

export function countZipPaintRewrites(map: maplibregl.Map): void {
  const original = map.setPaintProperty.bind(map);
  map.setPaintProperty = (layer, ...rest) => {
    if (layer.startsWith("zips-")) count("map:sourceReload");
    return original(layer, ...rest);
  };
}

export function loadedZips(map: maplibregl.Map): string[] {
  if (!map.getSource(ZIP_SOURCE)) return [];
  const feats = map.querySourceFeatures(ZIP_SOURCE, { sourceLayer: SOURCE_LAYER });
  const seen = new Set<string>();
  for (const f of feats) if (f.id !== undefined) seen.add(String(f.id));
  return [...seen];
}
