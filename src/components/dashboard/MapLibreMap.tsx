import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from 'maplibre-gl';
import type { MapMouseEvent, Map, StyleSpecification } from 'maplibre-gl';
import "maplibre-gl/dist/maplibre-gl.css";
import "@/lib/maplibre-worker";
import { createMetricPopupContent } from "./map/utils";
import { ZipData } from "./map/types";
import { useLatest } from "@/hooks/use-latest";
import { reportMapError } from "./map/error";
import { HL_SOURCE, OUTLIER_LAYER, OUTLINES, installZipLayers, pointLayers } from "./map/layers";
import { SNAP_PEEK } from "./MobileBottomSheet";
import { BASEMAP_STYLE, withoutTransportation } from "@/lib/basemap";
import { addPMTilesProtocol } from "@/lib/pmtiles-protocol";
import { trackError, trackOnce } from "@/lib/analytics";
import { toast } from "@/hooks/use-toast";
import { Fullscreen } from "lucide-react";
import {
  ChoroplethPainter, FILL, SOURCE_LAYER, ZIP_SOURCE,
  countZipPaintRewrites, loadedZips,
} from "@/lib/choropleth-painter";
import type { ClassSource } from "@/lib/class-source";
import type { ZipTable } from "@/lib/zip-table";
import type { Manifest } from "@/lib/manifest";
import type { View } from "@/hooks/useUrlState";
import { mark, metricSwitchTicket, finishMetricSwitch } from "@/lib/perf";
import type { ProgressData } from "@/workers/worker-types";

export interface MetroHighlight {
  name: string;
  zips: readonly string[];
  bounds: [[number, number], [number, number]] | null;
}

interface MapProps {
  selectedMetric: string;
  onZipSelect: (zipData: ZipData) => void;
  selectedZip?: string;
  comparedZip?: string;
  /** The phone's detail sheet is up and covers the lower part of the map. */
  sheetOpen?: boolean;
  manifest?: Manifest | null;
  searchZip?: string;
  searchTrigger?: number;
  metroHighlight?: MetroHighlight | null;
  store: ZipTable | null;
  coreStore?: ZipTable | null;
  onFullColour?: () => void;
  onMapClick?: () => void;
  isLoading: boolean;
  loadingProgress?: ProgressData;
  classSource: ClassSource | null;
  onMapMove: (
    loaded: () => readonly string[],
    bounds: maplibregl.LngLatBounds,
    view?: { lat: number; lng: number; zoom: number },
    reset?: boolean,
  ) => void;
  onZipTilesLoaded?: () => void;
  onUserInteraction?: () => void;
  showLisa?: boolean;
  initialCenter?: [number, number];
  initialZoom?: number;
  initialBounds?: View["bounds"];
  navigationView?: View;
}

const BASEMAP_TIMEOUT_MS = 10_000;
const FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  // Carto's glyphs, for the ZIP labels only. If they fail too the labels are missing, nothing else.
  glyphs: "https://tiles.basemaps.cartocdn.com/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#fafaf8" } }],
};

const DEFAULT_BOUNDS: NonNullable<MetroHighlight["bounds"]> = [
  [-124.7844079, 24.7433195],
  [-66.9513812, 49.3457868],
];

function padding({ clientWidth, clientHeight }: HTMLElement) {
  return Math.min(Math.min(clientWidth, clientHeight) * 0.12, clientWidth < 700 ? clientWidth * 0.06 : 100);
}

function createMap(container: HTMLElement, initial: MapProps) {
  addPMTilesProtocol();
  const { initialCenter: center, initialZoom: zoom, initialBounds: bounds = DEFAULT_BOUNDS } = initial;
  const span = DEFAULT_BOUNDS[1][0] - DEFAULT_BOUNDS[0][0];
  // At z2 the tiles omit subpixel ZIPs. Relax the z3 floor only to fit the lower 48 on narrow screens.
  const fitZoom = Math.log2((Math.max(1, container.clientWidth * 0.92) * 360) / (512 * span));
  const map = new maplibregl.Map({
    container,
    minZoom: Math.max(2, Math.min(3, fitZoom)),
    maxZoom: 12, // Tiles stop at z10. Re-tile before raising this past 14.
    ...(center && zoom !== undefined && isFinite(center[0]) && isFinite(center[1]) && isFinite(zoom)
      ? { center, zoom }
      : { bounds, fitBoundsOptions: { padding: padding(container), maxZoom: 11 } }),
    attributionControl: false,
  });
  // Stronger than the default 1/100, which felt stiff on a trackpad. Mouse wheels keep their own rate.
  map.scrollZoom.setZoomRate(1 / 65);
  return map;
}

type Flag = Record<string, boolean | number>;

function flag(map: Map, ids: string | readonly string[], state: Flag | ((id: string) => Flag)) {
  if (!map.getSource(HL_SOURCE)) return;
  function write(id: string) {
    const target = { source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id };
    map.setFeatureState(target, typeof state === "function" ? state(id) : state);
  }
  if (typeof ids === "string") write(ids);
  else for (const id of ids) write(id);
}

function interactions(map: Map, latest: React.MutableRefObject<MapProps>, labels: () => void) {
  let notified = false;
  let hovered: string | undefined;
  let held: string | undefined;
  let popup: maplibregl.Popup | undefined;
  let frame: number | undefined;
  let mouse: MapMouseEvent;

  function notify() {
    if (notified) return;
    notified = true;
    latest.current.onUserInteraction?.();
  }

  function clearHover() {
    if (hovered) flag(map, hovered, { hovered: false });
    hovered = undefined;
  }

  function hide() {
    popup?.remove();
    clearHover();
  }

  function hover() {
    frame = undefined;
    if (!map.getLayer(FILL)) return;
    try {
      const [hit] = map.queryRenderedFeatures(mouse.point, { layers: [FILL] });
      map.getCanvas().style.cursor = hit ? "pointer" : "";
      const { store, selectedMetric, manifest } = latest.current;
      if (!hit || !store?.hasMetricPack(selectedMetric)) return hide();
      const props = hit.properties ?? {};
      const zip = props.ZCTA5CE20 || props.zipCode || props.id;
      if (zip && zip === hovered && popup) {
        popup.setLngLat(mouse.lngLat);
        return;
      }
      const row = zip && store.get(zip);
      if (!row) return hide();
      clearHover();
      flag(map, zip, { hovered: true });
      hovered = zip;
      popup ??= new maplibregl.Popup({ closeButton: false, offset: [0, -10], maxWidth: "320px" });
      popup.setLngLat(mouse.lngLat).setDOMContent(createMetricPopupContent(row, selectedMetric, manifest)).addTo(map);
    } catch (err) {
      reportMapError(err, "map_mousemove_error", "Mousemove error", "mousemove error");
    }
  }

  /** Opens the clicked ZIP, or keeps it until the details arrive. */
  function select() {
    const { coreStore = latest.current.store, onZipSelect } = latest.current;
    if (!coreStore) return false;
    const row = held && coreStore.get(held);
    held = undefined;
    if (row) onZipSelect(row);
    return true;
  }

  map.on("mousemove", event => {
    notify();
    mouse = event;
    frame ??= requestAnimationFrame(hover);
  });
  map.on("mouseout", () => {
    map.getCanvas().style.cursor = "";
    hide();
  });
  map.on("click", ({ point }) => {
    latest.current.onMapClick?.();
    notify();
    if (!map.getLayer(FILL)) return;
    const { x, y } = point;
    const marker = map.getLayer(OUTLIER_LAYER) && map.queryRenderedFeatures(
      [[x - 6, y - 6], [x + 6, y + 6]], { layers: [OUTLIER_LAYER] },
    )[0];
    const hit = marker || map.queryRenderedFeatures(point, { layers: [FILL] })[0];
    if (!hit) return;
    const props = hit.properties ?? {};
    held = props.ZCTA5CE20 || props.zip || props.zipCode || props.id;
    if (!select()) toast({ title: `Loading ZIP ${held}` });
  });
  map.on("sourcedata", event => {
    if (event.sourceId === ZIP_SOURCE && event.isSourceLoaded) latest.current.onZipTilesLoaded?.();
  });
  map.on("moveend", (event: maplibregl.MapLibreEvent & { reset?: boolean }) => {
    labels();
    reportView(map, latest.current, event.reset === true);
  });

  return {
    select,
    restore() {
      if (hovered) flag(map, hovered, { hovered: true });
    },
    refresh() {
      if (!hovered || !popup?.isOpen()) return;
      const { store, selectedMetric, manifest } = latest.current;
      const row = store?.hasMetricPack(selectedMetric) && store.get(hovered);
      if (row) popup.setDOMContent(createMetricPopupContent(row, selectedMetric, manifest));
      else hide();
    },
    dispose() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      popup?.remove();
    },
  };
}

function reportView(map: Map, props: MapProps, reset?: boolean) {
  const { lat, lng } = map.getCenter();
  const loaded = () => loadedZips(map);
  const bounds = map.getBounds();
  const view = { lat, lng, zoom: map.getZoom() };
  if (reset === undefined) props.onMapMove(loaded, bounds, view);
  else props.onMapMove(loaded, bounds, view, reset);
}

interface ZipStyle {
  map: Map;
  painter: ChoroplethPainter;
  points: ReturnType<typeof pointLayers>;
  outlined: { highlighted?: string; compared?: string };
  metro: readonly string[];
}

export function MapLibreMap(props: MapProps) {
  const {
    selectedMetric, selectedZip, comparedZip, sheetOpen = false, searchZip, searchTrigger, metroHighlight, store, coreStore = store,
    onFullColour, isLoading, loadingProgress, classSource, showLisa = false, navigationView,
  } = props;
  const latest = useLatest(props);
  const mapContainer = useRef<HTMLDivElement>(null);
  const [navGroupEl, setNavGroupEl] = useState<HTMLElement | null>(null);
  const [style, setStyle] = useState<ZipStyle>();
  const map = style?.map;
  const [error, setError] = useState<string | null>(null);
  const [hasPainted, setHasPainted] = useState(false);
  const lastSource = useRef<ClassSource | null>(null);
  const handlers = useRef<ReturnType<typeof interactions>>();

  useEffect(() => {
    const container = mapContainer.current!;
    const initial = latest.current;
    let instance: Map | undefined;
    let current: ZipStyle | undefined;
    let disposed = false;
    let width = 0;
    let height = 0;
    let resizeTimer: ReturnType<typeof setTimeout>;
    let fallbackTimer: ReturnType<typeof setTimeout>;

    function recover() {
      requestAnimationFrame(() => {
        if (disposed) return;
        instance?.resize();
        instance?.triggerRepaint();
      });
    }

    function setup(map: Map) {
      map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
      const nav = new maplibregl.NavigationControl();
      map.addControl({
        onAdd: target => {
          const el = nav.onAdd(target);
          setNavGroupEl(el);
          return el;
        },
        onRemove: () => {
          setNavGroupEl(null);
          nav.onRemove();
        },
      }, "top-right");

      let loaded = false;
      let fellBack = false;
      function fallback(reason: string) {
        if (fellBack) return;
        fellBack = true;
        loaded = true;
        console.warn("[Map] Basemap unavailable, drawing without it:", reason);
        trackError("basemap_fallback", reason);
        map.setStyle(FALLBACK_STYLE, { diff: false });
      }
      fallbackTimer = setTimeout(() => fallback(`no style after ${BASEMAP_TIMEOUT_MS} ms`), BASEMAP_TIMEOUT_MS);
      map.on("error", event => {
        const { sourceId, tile } = event as { sourceId?: string; tile?: unknown };
        const { error } = event;
        const message = error?.message ?? "Map internal error";
        if (sourceId === ZIP_SOURCE && !tile) {
          trackError("pmtiles_load_failed", message);
          setError("Could not load ZIP shapes. The housing map is unavailable. Retry to load it again.");
        } else if (/decoding|decode|webgl context|context.*lost|lost.*context/i.test(message)) {
          console.warn("[Map] Recoverable map error (suppressed):", message);
          recover();
        } else if (loaded || sourceId) {
          console.warn("[Map] Non-fatal map error:", error ?? event);
          trackError("map_tile_error", message);
        } else fallback(message);
      });

      countZipPaintRewrites(map);
      (window as Window & { __map?: Map }).__map = map;
      function firstTiles() {
        if (!map.getSource(ZIP_SOURCE)) return;
        map.off("idle", firstTiles);
        mark("map:firstTiles");
      }
      map.on("idle", firstTiles);
      map.on("style.load", () => {
        loaded = true;
        clearTimeout(fallbackTimer);
        if (!current) mark("map:styleLoad");
        try {
          // After a lost graphics context MapLibre brings back the layers but not the ZIP colours
          // or highlights, so everything below runs again either way.
          if (!map.getSource(ZIP_SOURCE)) installZipLayers(map);
          current?.painter.dispose();
          const painter = new ChoroplethPainter(map, () => trackOnce("map_first_colour", {
            metric: latest.current.selectedMetric, value_ms: Math.round(performance.now()),
          }));
          current = { map, painter, points: pointLayers(map), outlined: {}, metro: [] };
          handlers.current?.restore();
          setStyle(current);
        } catch (err) {
          reportMapError(err, "pmtiles_layer_failed", "Failed to load PMTiles", "Add PMTiles layer failed");
          setError("Failed to load map data. Try refreshing.");
          return;
        }
        // Map-wide listeners survive a style replacement.
        if (handlers.current) return;
        reportView(map, latest.current);
        handlers.current = interactions(map, latest, () => {
          const { coreStore = latest.current.store } = latest.current;
          current?.points.labels(coreStore);
        });
      });
      map.setStyle(BASEMAP_STYLE, { transformStyle: withoutTransportation });
    }

    function resize() {
      if (disposed) return;
      const { clientWidth, clientHeight } = container;
      if (!instance) {
        // Layout may initially report 0x0. Retry initialization on the next resize.
        if (!clientWidth || !clientHeight) return;
        try {
          const map = createMap(container, initial);
          setup(map);
          instance = map;
          width = clientWidth;
          height = clientHeight;
        } catch (err) {
          reportMapError(err, "map_init_failed", "Map initialization failed", "Map init failed");
          setError("Could not initialize the map. Reload to try again.");
        }
      } else if (Math.abs(clientWidth - width) > 5 || Math.abs(clientHeight - height) > 5) {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          width = clientWidth;
          height = clientHeight;
          instance?.resize();
        }, 150);
      }
    }

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    function onVisibility() {
      if (document.visibilityState === "visible" && instance) recover();
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(resizeTimer);
      clearTimeout(fallbackTimer);
      handlers.current?.dispose();
      handlers.current = undefined;
      current?.painter.dispose();
      try {
        instance?.remove();
      } catch (err) {
        reportMapError(err, "map_removal_failed", "Map removal failed",
          "[MapLibreMap] error removing map", "warn");
      }
      setStyle(undefined);
    };
  }, [latest]);

  function fit(map: Map, duration: number, bounds?: MetroHighlight["bounds"]) {
    const options = { padding: padding(mapContainer.current!), duration };
    if (bounds) map.fitBounds(bounds, { ...options, maxZoom: 11 });
    else map.fitBounds(DEFAULT_BOUNDS, options, { reset: true });
  }

  useEffect(() => {
    if (!map || !navigationView) return;
    const { lat, lng, zoom, bounds } = navigationView;
    const center = lat !== undefined && lng !== undefined ? [lng, lat] as [number, number] : undefined;
    if (!center || zoom === undefined) fit(map, 0, bounds);
    if (center || zoom !== undefined) {
      map.jumpTo({ ...(center && { center }), ...(zoom !== undefined && { zoom }) });
    }
  }, [map, navigationView]);

  useEffect(() => {
    if (!style) return;
    if (!classSource) {
      // A replacement style needs the previous colours while the next metric downloads.
      if (lastSource.current) style.painter.schedule(lastSource.current);
      return;
    }
    lastSource.current = classSource;
    const ticket = metricSwitchTicket(selectedMetric);
    style.painter.schedule(classSource, () => {
      if (latest.current.selectedMetric !== selectedMetric) return;
      setHasPainted(true);
      onFullColour?.();
      finishMetricSwitch(ticket);
    });
  }, [style, classSource, selectedMetric, onFullColour, latest]);

  useEffect(() => {
    if (coreStore) style?.points.update(coreStore);
    handlers.current?.select();
  }, [style, coreStore]);

  useEffect(() => {
    if (style?.map.getLayer(OUTLIER_LAYER)) {
      style.map.setLayoutProperty(OUTLIER_LAYER, "visibility", showLisa ? "visible" : "none");
    }
  }, [style, showLisa]);

  useEffect(() => {
    handlers.current?.refresh();
  }, [selectedMetric, store]);

  useEffect(() => {
    if (!style) return;
    const zips = { highlighted: selectedZip, compared: comparedZip };
    for (const key of Object.keys(OUTLINES) as (keyof typeof OUTLINES)[]) {
      const last = style.outlined[key];
      const zip = zips[key];
      if (last && last !== zip) flag(style.map, last, { [key]: false });
      if (zip) flag(style.map, zip, { [key]: true });
      style.outlined[key] = zip;
    }
  }, [style, selectedZip, comparedZip]);

  const covered = () => sheetOpen ? mapContainer.current!.clientHeight * SNAP_PEEK / 100 : 0;
  const centerOf = (zip: string | undefined): [number, number] | null => {
    const target = zip ? coreStore?.get(zip) : null;
    return target?.longitude != null && target.latitude != null ? [target.longitude, target.latitude] : null;
  };

  // Bring a ZIP out from behind the phone's detail sheet.
  useEffect(() => {
    const center = centerOf(comparedZip ?? selectedZip);
    if (!map || !sheetOpen || !center) return;
    const { y } = map.project(center);
    const visible = mapContainer.current!.clientHeight - covered();
    if (y < 0 || y > visible * 0.8) map.easeTo({ center, offset: [0, -covered() / 2], duration: 500 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, sheetOpen, selectedZip, comparedZip, coreStore]);

  useEffect(() => {
    const center = centerOf(searchZip);
    if (map && center) map.flyTo({ center, zoom: 10, offset: [0, -covered() / 2], duration: 1500 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, searchZip, searchTrigger, coreStore]);

  useEffect(() => {
    if (!style) return;
    flag(style.map, style.metro, { metro: false });
    style.metro = metroHighlight?.zips ?? [];
    flag(style.map, style.metro, { metro: true });
  }, [style, metroHighlight]);

  useEffect(() => {
    if (map && metroHighlight?.bounds) fit(map, 1500, metroHighlight.bounds);
  }, [map, metroHighlight]);

  useEffect(() => {
    const source = classSource ?? lastSource.current;
    if (style && source && metroHighlight) {
      flag(style.map, metroHighlight.zips, id => ({ k: source.classOf(id) }));
    }
  }, [style, metroHighlight, classSource]);

  const { phase, total } = loadingProgress ?? {};
  const processed = loadingProgress?.processed ?? 0;
  const loading = isLoading && !store?.n && !hasPainted;
  return (
    <div className="absolute inset-0 w-full h-full min-h-[400px]">
      <div
        ref={mapContainer}
        className="w-full h-full"
        style={{ minHeight: "400px" }}
        role="application"
        aria-label="Interactive U.S. housing market choropleth map"
      >
        <span className="sr-only">
          Interactive map showing ZIP-code level housing data. Use the search box to find specific ZIP codes.
        </span>
      </div>
      {map && !error && navGroupEl && createPortal(
        <button
          type="button"
          onClick={() => fit(map, 1000)}
          // Inline: maplibre-gl.css sets `display: block` on control buttons at higher
          // specificity than a Tailwind class, which left the icon on the text baseline.
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          aria-label="Reset map to default view"
          title="Reset to default view"
        >
          <Fullscreen style={{ width: '18px', height: '18px', color: '#333' }} />
        </button>,
        navGroupEl,
      )}
      {(loading || !map || error) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/80 z-10">
          {error ? (
            <div role="alert" className="text-red-500 px-6 text-center">
              <p className="font-bold">{error}</p>
              <button className="mt-2 underline" onClick={() => window.location.reload()}>Retry map</button>
            </div>
          ) : (
            <>
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary" />
              <div className="w-56 flex flex-col items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {phase || "Loading map…"}
                </span>
                {total ? (
                  <>
                    <div
                      className="w-full h-1.5 rounded-full bg-muted overflow-hidden"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={total}
                      aria-valuenow={processed}
                      aria-label="Loading housing data"
                    >
                      <div
                        className="h-full bg-primary transition-[width] duration-200"
                        style={{
                          width: `${Math.min(100, Math.round((processed / total) * 100))}%`,
                        }}
                      />
                    </div>
                    <span className="text-xs tabular-nums text-muted-foreground/80">
                      {processed.toLocaleString()} of {total.toLocaleString()} columns
                    </span>
                  </>
                ) : null}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
