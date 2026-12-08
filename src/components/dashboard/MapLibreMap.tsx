import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from 'maplibre-gl';
import type { MapMouseEvent, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import "maplibre-gl/dist/maplibre-gl.css";
import "@/lib/maplibre-worker";
import { createMetricPopupContent } from "./map/utils";
import { ZipData } from "./map/types";
import { dataUrl } from "@/lib/data-url";
import { BASEMAP_STYLE, withoutTransportation } from "@/lib/basemap";
import { addPMTilesProtocol } from "@/lib/pmtiles-protocol";
import { trackError, trackOnce } from "@/lib/analytics";
import { toast } from "@/hooks/use-toast";
import { Fullscreen } from "lucide-react";
import {
  ChoroplethPainter, classOpacityExpression, classPaintExpression, outlierColorExpression,
  countZipPaintRewrites, loadedZips,
} from "@/lib/choropleth-painter";
import type { ClassSource } from "@/lib/class-source";
import type { ZipTable } from "@/lib/zip-table";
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
  searchZip?: string;
  searchTrigger?: number;
  /** A searched metro to outline and fit. A new object refits even for the same metro. */
  metroHighlight?: MetroHighlight | null;
  /** Null until the snapshot lands. The map still paints without it — the paint
   *  table colours the fill — so nothing here may block on it. */
  store: ZipTable | null;
  coreStore?: ZipTable | null;
  onFullColour?: () => void;
  onMapClick?: () => void;
  isLoading: boolean;
  loadingProgress?: ProgressData;
  /** The one live class authority. Swapping it bumps an epoch; the painter
   *  rewrites the full ZIP set and the paint expression never changes. */
  classSource: ClassSource | null;
  /** Lazy accessor for ZIPs on loaded tiles (a `querySourceFeatures` over every tile), so
   *  only auto-scale, which is off by default, pays for it. */
  onMapMove: (
    loaded: () => readonly string[],
    bounds: maplibregl.LngLatBounds,
    view?: { lat: number; lng: number; zoom: number },
    /** The move was the reset button's; the URL should drop its view, not record this one. */
    reset?: boolean,
  ) => void;
  onZipTilesLoaded?: () => void;
  onUserInteraction?: () => void;
  /** Mark the ZIPs whose price disagrees with their neighbours. Off by default. */
  showLisa?: boolean;
  initialCenter?: [number, number];
  initialZoom?: number;
  navigationView?: { lat?: number; lng?: number; zoom?: number };
}

/** The ZIP layers need nothing from Carto, so a basemap that fails or hangs past this
 *  gives way to FALLBACK_STYLE instead of holding the whole map on "Loading map...". */
const BASEMAP_TIMEOUT_MS = 10_000;
const FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  // Carto's glyphs, for the ZIP labels only. If they fail too the labels are missing, nothing else.
  glyphs: "https://tiles.basemaps.cartocdn.com/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#fafaf8" } }],
};

/**
 * The same tileset again, for every layer that reads a highlight flag. MapLibre re-evaluates
 * each feature-state layer on a source for every ZIP whose state changed, whichever key
 * changed. On one source, writing ~33,000 classes re-ran five highlight layers that draw
 * nothing: a metric switch took 3.2-4.3 s at 4x CPU against 0.45 s for the fill alone
 * (audit of 2026-11-16, P0). Class writes go to ZIP_SOURCE only; hover, selection and metro
 * flags go here, plus the class of metro members for the mask.
 */
const ZIP_SOURCE = "zips";
const HL_SOURCE = "zips-hl";
const SOURCE_LAYER = "us_zip_codes";
const LABEL_SOURCE = "zip-labels";
const OUTLIER_SOURCE = "zip-outliers";
const OUTLIER_LAYER = "zip-outliers-dots";
/** ZIP numbers appear here. Below it the polygons are too small to label. */
const LABEL_MIN_ZOOM = 9.5;
/** Degrees of slack around the viewport, so a label near the edge is already
 *  placed when the pan brings it in rather than popping in afterwards. */
const LABEL_MARGIN_DEG = 0.25;

type PointFC = GeoJSON.FeatureCollection<GeoJSON.Point>;
const EMPTY_FC: PointFC = { type: "FeatureCollection", features: [] };

/** The lower 48, and the view the map opens on. Was written out twice, once at
 *  init and once in the reset button; the zoom floor below needs its width too. */
const DEFAULT_BOUNDS: [[number, number], [number, number]] = [
  [-124.7844079, 24.7433195],
  [-66.9513812, 49.3457868],
];

/** What the tileset actually carries (`geometry.lock.json` min_zoom). */
const TILESET_MIN_ZOOM = 2;
/** How far out the map lets a wide screen zoom. Coverage is complete only from z7: below
 *  it the tiles drop ZCTAs under 0.12 px across (207 at z3, 567 at z2), none with enough
 *  sales to rank, and search flies to z10 where every one is drawn. */
const COVERAGE_MIN_ZOOM = 3;
/** How much of the container width the country is allowed to fill when the
 *  floor has to be relaxed, leaving a visible margin rather than bleeding the
 *  coasts off both edges. */
const FIT_WIDTH_FRACTION = 0.92;


/**
 * Zoom floor. z3 guarantees every ZCTA has a polygon, but a 375 px phone cannot fit the lower
 * 48 at z3, so narrow viewports may go to the tileset's z2 (missing 75 of 33,780 ZCTAs, all
 * sub-pixel there). Viewports wider than ~715 px keep z3.
 */
function zoomFloorFor(containerWidthPx: number): number {
  const spanDeg = DEFAULT_BOUNDS[1][0] - DEFAULT_BOUNDS[0][0];
  const usable = Math.max(1, containerWidthPx * FIT_WIDTH_FRACTION);
  // World width at zoom z is 512 * 2^z CSS px.
  const fitZoom = Math.log2((usable * 360) / (512 * spanDeg));
  return Math.max(TILESET_MIN_ZOOM, Math.min(COVERAGE_MIN_ZOOM, fitZoom));
}

export function MapLibreMap({
  selectedMetric,
  onZipSelect,
  selectedZip,
  searchZip,
  searchTrigger,
  metroHighlight,
  store,
  coreStore = store,
  onFullColour,
  onMapClick,
  isLoading,
  loadingProgress,
  classSource,
  onMapMove,
  onZipTilesLoaded,
  onUserInteraction,
  showLisa = false,
  initialCenter,
  initialZoom,
  navigationView,
}: MapProps) {
  const mapContainer = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  // The reset button is the fourth button INSIDE MapLibre's zoom/compass group, portaled into
  // the NavigationControl's own container. It used to be an absolutely positioned sibling with a
  // hard-coded `top`, and on phones it drifted away from the zoom buttons at a different size.
  // Inside the group it inherits their size, divider and position from MapLibre's CSS. Keep it there.
  const [navGroupEl, setNavGroupEl] = useState<HTMLElement | null>(null);
  const [zipStyle, setZipStyle] = useState(0);
  const isMapReady = zipStyle > 0;
  const [error, setError] = useState<string | null>(null);
  const interactionsSetup = useRef(false);
  /** Colours have reached the map once; the loading veil must not come back over them. */
  const [hasPainted, setHasPainted] = useState(false);
  const mousemoveRafRef = useRef<number | null>(null);
  const lastMouseEventRef = useRef<MapMouseEvent | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const painterRef = useRef<ChoroplethPainter | null>(null);
  const lastClassSourceRef = useRef<ClassSource | null>(null);
  const selectedMetricRef = useRef(selectedMetric);
  selectedMetricRef.current = selectedMetric;
  const highlightedZipRef = useRef<string | null>(null);
  const metroZipsRef = useRef<readonly string[]>([]);
  /** The ZIP currently under the cursor, so the popup is rebuilt on change only. */
  const hoveredZipRef = useRef<string | null>(null);
  /** Features currently in the label source, so an already-empty source is not
   *  re-set to empty on every moveend below the label zoom. */
  const labelCountRef = useRef(0);
  const containerSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const resizeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const basemapTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userInteractionNotifiedRef = useRef(false);
  const initialViewRef = useRef({ center: initialCenter, zoom: initialZoom });

  const getDynamicPadding = useCallback((container: HTMLDivElement) => {
    const minDim = Math.min(container.clientWidth, container.clientHeight);
    // Cap padding at 6% a side on phones, where the short side is the width.
    const cap = container.clientWidth < 700 ? container.clientWidth * 0.06 : 100;
    return Math.min(minDim * 0.12, cap);
  }, []);

  const applyLabelContrast = useCallback((map: maplibregl.Map) => {
    const style = map.getStyle();
    if (!style?.layers) return;

    style.layers.forEach((layer: LayerSpecification) => {
      if (layer.type !== "symbol") return;
      const layout = (layer.layout ?? {}) as Record<string, unknown>;
      if (!layout["text-field"]) return;

      try {
        map.setPaintProperty(layer.id, "text-halo-color", "rgba(255,255,255,0.95)");
        map.setPaintProperty(layer.id, "text-halo-width", 1);
        map.setPaintProperty(layer.id, "text-halo-blur", 0.2);
      } catch (err) {
        console.warn(`[Map] Could not update label contrast for ${layer.id}`, err);
      }
    });
  }, []);

  // Refs for current data to avoid stale closures
  const propsRef = useRef({ store, coreStore, selectedMetric, onZipSelect, onMapClick });
  useEffect(() => {
    propsRef.current = { store, coreStore, selectedMetric, onZipSelect, onMapClick };
  }, [store, coreStore, selectedMetric, onZipSelect, onMapClick]);
  const hasData = useMemo(() => (store?.n ?? 0) > 0, [store]);
  const recoverMapView = useCallback((map: maplibregl.Map) => {
    requestAnimationFrame(() => {
      map.resize();
      map.triggerRepaint();
    });
  }, []);

  const onMapMoveRef = useRef(onMapMove);
  useEffect(() => {
    onMapMoveRef.current = onMapMove;
  }, [onMapMove]);
  const onUserInteractionRef = useRef(onUserInteraction);
  useEffect(() => {
    onUserInteractionRef.current = onUserInteraction;
  }, [onUserInteraction]);

  const onZipTilesLoadedRef = useRef(onZipTilesLoaded);
  useEffect(() => { onZipTilesLoadedRef.current = onZipTilesLoaded; }, [onZipTilesLoaded]);

  // Map-wide handlers survive a style replacement.
  const setupMapInteractions = useCallback((map: maplibregl.Map) => {
    if (interactionsSetup.current) return;

    const layerId = "zips-fill";

    const notifyUserInteraction = () => {
      if (userInteractionNotifiedRef.current) return;
      userInteractionNotifiedRef.current = true;
      onUserInteractionRef.current?.();
    };

    /** Clear the hover outline, wherever it currently is. */
    const clearHover = () => {
      if (hoveredZipRef.current === null) return;
      if (map.getSource(HL_SOURCE)) {
        map.setFeatureState(
          { source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id: hoveredZipRef.current },
          { hovered: false },
        );
      }
      hoveredZipRef.current = null;
    };

    const mousemoveHandler = (e: MapMouseEvent) => {
      notifyUserInteraction();
      lastMouseEventRef.current = e;
      if (mousemoveRafRef.current) return;
      mousemoveRafRef.current = requestAnimationFrame(() => {
        const ev = lastMouseEventRef.current;
        mousemoveRafRef.current = null;
        if (!ev || !map.getLayer(layerId)) return;

        try {
          const features = map.queryRenderedFeatures(ev.point, { layers: [layerId] });
          const isHovering = features.length > 0;
          map.getCanvas().style.cursor = isHovering ? "pointer" : "";

          if (!isHovering) {
            popupRef.current?.remove();
            clearHover();
            return;
          }

          const props = features[0].properties ?? {};
          const zipCode = (props.ZCTA5CE20 || props.zipCode || props.id) as string;
          const { store: currentStore, selectedMetric: currentMetric } = propsRef.current;

          if (!currentStore?.hasMetricPack(currentMetric)) {
            popupRef.current?.remove();
            clearHover();
            return;
          }

          // Rebuild popup DOM only when the hovered ZIP changes; within a ZIP just move it.
          if (zipCode && zipCode === hoveredZipRef.current && popupRef.current) {
            popupRef.current.setLngLat(ev.lngLat);
            return;
          }

          // One object per hover, materialised on demand — not 33,771 at load.
          const row = zipCode ? currentStore?.get(zipCode) : null;

          if (!row) {
            popupRef.current?.remove();
            clearHover();
            return;
          }

          // The map itself reacting to the cursor. Without this the only hover
          // feedback was the popup, so the surface being pointed at never
          // acknowledged the pointer and the map read as unresponsive.
          clearHover();
          map.setFeatureState(
            { source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id: zipCode },
            { hovered: true },
          );
          hoveredZipRef.current = zipCode;

          if (!popupRef.current) {
            popupRef.current = new maplibregl.Popup({
              closeButton: false, offset: [0, -10], maxWidth: "320px"
            });
          }

          popupRef.current
            .setLngLat(ev.lngLat)
            .setDOMContent(createMetricPopupContent(row, currentMetric))
            .addTo(map);

        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : "Mousemove error";
          console.error("mousemove error", err);
          trackError("map_mousemove_error", errMsg);
        }
      });
    };

    const clickHandler = (e: MapMouseEvent) => {
      propsRef.current.onMapClick?.();
      notifyUserInteraction();
      if (!map.getLayer(layerId)) return;
      // Markers first, with a small hit box, then fall through to the fill.
      const hit = map.getLayer(OUTLIER_LAYER)
        ? map.queryRenderedFeatures(
            [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]],
            { layers: [OUTLIER_LAYER] },
          )
        : [];
      const features = hit.length
        ? hit
        : map.queryRenderedFeatures(e.point, { layers: [layerId] });

      if (!features.length) return;

      const props = features[0].properties ?? {};
      const zipCode = (props.ZCTA5CE20 || props.zip || props.zipCode || props.id) as string;
      const { coreStore: currentStore, onZipSelect: currentOnSelect } = propsRef.current;
      if (!currentStore) {
        // Paint can colour the map before the snapshot lands; search already
        // explains this, clicks used to fail silently.
        toast({
          title: "Still loading ZIP details",
          description: "The map is ready but the data behind it is not. Try again in a moment.",
        });
        return;
      }
      const row = zipCode ? currentStore.get(zipCode) : null;
      if (row) currentOnSelect(row);
    };

    const mouseoutHandler = () => {
      map.getCanvas().style.cursor = "";
      popupRef.current?.remove();
      clearHover();
    };

    const moveEndHandler = (e: maplibregl.MapLibreEvent & { reset?: boolean }) => {
      const center = map.getCenter();
      labelBuildRef.current();
      onMapMoveRef.current(
        () => loadedZips(map),
        map.getBounds(),
        { lat: center.lat, lng: center.lng, zoom: map.getZoom() },
        e.reset === true,
      );
    };

    map.on("mousemove", mousemoveHandler);
    map.on("click", clickHandler);
    map.on("mouseout", mouseoutHandler);
    map.on("moveend", moveEndHandler);
    map.on("sourcedata", (e) => {
      if (e.sourceId === ZIP_SOURCE && e.isSourceLoaded) onZipTilesLoadedRef.current?.();
    });

    interactionsSetup.current = true;
  }, []);

  const installZipLayers = useCallback((map: maplibregl.Map) => {
    try {
      const pmtilesUrl = dataUrl("us_zip_codes.pmtiles");

      for (const id of [ZIP_SOURCE, HL_SOURCE]) {
        map.addSource(id, {
          type: "vector",
          url: `pmtiles://${pmtilesUrl}`,
          promoteId: "ZCTA5CE20"
        });
      }

      const layers = map.getStyle().layers;
      const stateBoundaryLayer = layers.find((l: LayerSpecification) => l.id === "boundary_state");
      const labelLayer = layers.find((l: LayerSpecification) => l.id === "watername_ocean");
      const beforeId = stateBoundaryLayer?.id || labelLayer?.id;

      // Fill layer. BOTH paint values are CONSTANT and are never rewritten:
      // that is the entire choropleth fix. The class index lives in
      // feature-state, which setFeatureState updates without a source reload.
      map.addLayer({
        id: "zips-fill",
        type: "fill",
        source: ZIP_SOURCE,
        "source-layer": SOURCE_LAYER,
        paint: {
          "fill-color": classPaintExpression() as never,
          "fill-opacity": classOpacityExpression() as never,
        }
      }, beforeId);

      // Metro outline, outermost edge only. Every member ZIP strokes its own edge, then the mask
      // repaints those ZIPs' own fill on top. An interior edge has a member on both sides, so
      // both halves of its stroke are covered; an outer edge keeps the half that falls outside.
      // Widths are double the ZIP highlight's because only half survives. Feature-state only,
      // on HL_SOURCE, so the mask's class is copied there for the metro's members.
      const inMetro: maplibregl.ExpressionSpecification = ["boolean", ["feature-state", "metro"], false];
      map.addLayer({
        id: "zips-metro-halo",
        type: "line",
        source: HL_SOURCE,
        "source-layer": SOURCE_LAYER,
        paint: {
          "line-color": "#ffffff",
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 8, 6, 10, 10, 12, 12, 14],
          "line-opacity": ["case", inMetro, 1, 0],
        },
      }, beforeId);
      map.addLayer({
        id: "zips-metro-line",
        type: "line",
        source: HL_SOURCE,
        "source-layer": SOURCE_LAYER,
        paint: {
          "line-color": "#0086B3",
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 4, 6, 6, 10, 8, 12, 10],
          "line-opacity": ["case", inMetro, 1, 0],
        },
      }, beforeId);
      map.addLayer({
        id: "zips-metro-mask",
        type: "fill",
        source: HL_SOURCE,
        "source-layer": SOURCE_LAYER,
        paint: {
          "fill-color": classPaintExpression() as never,
          "fill-opacity": ["case", inMetro, 1, 0],
          // Antialiased edges let a sliver of the stroke through every interior seam.
          "fill-antialias": false,
        },
      }, beforeId);

      // Point sources for labels and outlier markers. A polygon clipped across tiles gets one
      // symbol per piece (duplicate labels), and 47 outlier polygons are invisible at national zoom.
      map.addSource(LABEL_SOURCE, { type: "geojson", data: EMPTY_FC });
      map.addSource(OUTLIER_SOURCE, { type: "geojson", data: EMPTY_FC });

      const isSelected: maplibregl.ExpressionSpecification = ["boolean", ["feature-state", "highlighted"], false];
      const isHovered: maplibregl.ExpressionSpecification = ["boolean", ["feature-state", "hovered"], false];
      map.addLayer({
        id: "zips-selection-halo",
        type: "line",
        source: HL_SOURCE,
        "source-layer": SOURCE_LAYER,
        paint: {
          "line-color": "#ffffff",
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 5, 6, 6, 10, 7, 12, 8],
          "line-opacity": ["case", isSelected, 1, 0],
        },
      }, beforeId);

      // Every ZIP's edge. Constant paint, so class writes on its source never touch it.
      map.addLayer({
        id: "zips-border",
        type: "line",
        source: ZIP_SOURCE,
        "source-layer": SOURCE_LAYER,
        paint: {
          "line-color": "rgba(0,0,0,0.15)",
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.3, 6, 0.6, 10, 1.5, 12, 2],
          // Below z4 the border network packs into fewer pixels and greys the choropleth (stroke ink
          // ~0.198 km per km2 x width x km/px: darkening 4.8% at z4, 13.7% at z2). Opacity holds ink at
          // its z4 level: 0.33 at z2, 0.67 at z3, 1 from z4. Recompute if line-width changes.
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 2, 0.33, 3, 0.67, 4, 1],
        }
      }, beforeId);

      // Selected and hovered ZIP edges, over the plain border. Selection wins over hover.
      map.addLayer({
        id: "zips-highlight",
        type: "line",
        source: HL_SOURCE,
        "source-layer": SOURCE_LAYER,
        paint: {
          "line-color": ["case", isSelected, "#0086B3", "#1f2937"],
          "line-width": [
            "interpolate", ["linear"], ["zoom"],
            3, ["case", isSelected, 2, 1.2],
            6, ["case", isSelected, 3, 1.8],
            10, ["case", isSelected, 4, 2.5],
            12, ["case", isSelected, 5, 3],
          ],
          "line-opacity": ["case", ["any", isSelected, isHovered], 1, 0],
        }
      }, beforeId);

      // Price outliers: 47 ZIPs nationally, so this is cheap at any zoom and is
      // built once rather than per view. Above the borders, below the labels.
      map.addLayer({
        id: OUTLIER_LAYER,
        type: "circle",
        source: OUTLIER_SOURCE,
        layout: { visibility: "none" },
        paint: {
          "circle-color": outlierColorExpression() as never,
          "circle-radius": [
            "interpolate", ["linear"], ["zoom"], 3, 4, 7, 6, 12, 9,
          ] as never,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.5,
          "circle-opacity": 0.95,
        },
      });

      // One label per ZIP at its inner point. Overlap stays off to declutter dense metros.
      map.addLayer({
        id: "zips-labels",
        type: "symbol",
        source: LABEL_SOURCE,
        minzoom: LABEL_MIN_ZOOM,
        layout: {
          "text-field": ["get", "zip"],
          "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 9, 10, 12, 14],
          "text-allow-overlap": false,
          "text-padding": 8,
        },
        paint: {
          "text-color": "#1E40AF",
          "text-halo-color": "rgba(255,255,255,0.95)",
          "text-halo-width": 1.5,
        },
      });


      painterRef.current?.dispose();
      painterRef.current = new ChoroplethPainter(map);
      highlightedZipRef.current = null;
      metroZipsRef.current = [];
      labelCountRef.current = 0;
      if (hoveredZipRef.current) {
        map.setFeatureState(
          { source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id: hoveredZipRef.current },
          { hovered: true },
        );
      }
      setZipStyle((revision) => revision + 1);
      return true;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : "Failed to load PMTiles";
      console.error("Add PMTiles layer failed", err);
      trackError("pmtiles_layer_failed", errMsg);
      setError("Failed to load map data. Try refreshing.");
      return false;
    }
  }, []);

  const createAndInitializeMap = useCallback((container: HTMLDivElement) => {
    addPMTilesProtocol();
    const dynamicPadding = getDynamicPadding(container);

    // The starting view comes from props only, so one place decides where the map opens.
    const view = initialViewRef.current;
    const hasInitialView =
      view.center !== undefined && view.zoom !== undefined &&
      isFinite(view.center[0]) && isFinite(view.center[1]) && isFinite(view.zoom);

    const map = new maplibregl.Map({
      container,
      // Tiles go to z10; MapLibre overzooms to 12 with ~0.25 px error. Re-tile before raising
      // maxZoom past 14.
      minZoom: zoomFloorFor(container.clientWidth),
      maxZoom: 12,
      ...(hasInitialView
        ? { center: view.center!, zoom: view.zoom! }
        : { bounds: DEFAULT_BOUNDS, fitBoundsOptions: { padding: dynamicPadding } }),
      attributionControl: false,
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    const nav = new maplibregl.NavigationControl();
    map.addControl({
      onAdd: (m) => {
        const el = nav.onAdd(m);
        setNavGroupEl(el);
        return el;
      },
      onRemove: () => {
        setNavGroupEl(null);
        nav.onRemove();
      },
    }, "top-right");

    let styleLoaded = false;
    let fellBack = false;
    const fallBackToPlainBasemap = (reason: string) => {
      if (fellBack) return;
      fellBack = styleLoaded = true;
      console.warn("[Map] Basemap unavailable, drawing without it:", reason);
      trackError("basemap_fallback", reason);
      map.setStyle(FALLBACK_STYLE, { diff: false });
    };
    basemapTimeoutRef.current = setTimeout(
      () => fallBackToPlainBasemap(`no style after ${BASEMAP_TIMEOUT_MS} ms`), BASEMAP_TIMEOUT_MS,
    );

    map.on("error", (e) => {
      const mapError = e as { error?: { message?: string }; sourceId?: string; tile?: unknown };
      const errMsg = mapError?.error?.message ?? "Map internal error";
      if (mapError.sourceId === "zips" && !mapError.tile) {
        trackError("pmtiles_load_failed", errMsg);
        setError("Could not load ZIP shapes. The housing map is unavailable. Retry to load it again.");
        return;
      }
      const normalizedErr = errMsg.toLowerCase();
      const isDecodingError = normalizedErr.includes('decoding') || normalizedErr.includes('decode');
      const isContextLossError =
        normalizedErr.includes("webgl context") ||
        /context.*lost|lost.*context/.test(normalizedErr);
      if (isDecodingError || isContextLossError) {
        console.warn("[Map] Recoverable map error (suppressed):", errMsg);
        recoverMapView(map);
        return;
      }
      if (styleLoaded || mapError.sourceId) {
        console.warn("[Map] Non-fatal map error:", mapError?.error ?? e);
        trackError("map_tile_error", errMsg);
        return;
      }
      fallBackToPlainBasemap(errMsg);
    });

    countZipPaintRewrites(map);
    // Used by the browser benchmarks.
    (window as unknown as Record<string, unknown>).__map = map;

    const onFirstTiles = () => {
      if (!map.getSource(ZIP_SOURCE)) return;
      map.off("idle", onFirstTiles);
      mark("map:firstTiles");
    };
    map.on("idle", onFirstTiles);

    let reportedInitialView = false;
    map.on("style.load", () => {
      styleLoaded = true;
      if (basemapTimeoutRef.current) clearTimeout(basemapTimeoutRef.current);
      if (!reportedInitialView) mark("map:styleLoad");
      // The style's layers exist here, and ZIP tiles can start alongside basemap tiles.
      if (map.getSource(ZIP_SOURCE)) return;
      applyLabelContrast(map);
      if (!installZipLayers(map)) return;
      if (!reportedInitialView) {
        reportedInitialView = true;
        const center = map.getCenter();
        onMapMoveRef.current(
          () => loadedZips(map),
          map.getBounds(),
          { lat: center.lat, lng: center.lng, zoom: map.getZoom() },
        );
      }
      setupMapInteractions(map);
    });

    map.setStyle(BASEMAP_STYLE, { transformStyle: withoutTransportation });
    return map;
  }, [applyLabelContrast, getDynamicPadding, installZipLayers, recoverMapView, setupMapInteractions]);

  // Set up and tear down the map instance.
  useEffect(() => {
    if (!mapContainer.current) return;
    if (mapRef.current) return;

    const container = mapContainer.current;
    let didUnmount = false;

    const tryInit = () => {
      if (didUnmount) return;
      if (container.clientWidth === 0 || container.clientHeight === 0) return;

      try {
        const m = createAndInitializeMap(container);
        mapRef.current = m;
        containerSizeRef.current = { width: container.clientWidth, height: container.clientHeight };
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : "Map initialization failed";
        console.error("Map init failed", err);
        trackError("map_init_failed", errMsg);
        setError("Could not initialize the map. Reload to try again.");
      }
    };

    const handleResize = () => {
      if (didUnmount) return;

      // Retry init, not just resize: `tryInit` gives up on a 0x0 container, which left a blank
      // map with no error whenever layout had not settled yet.
      if (!mapRef.current) {
        tryInit();
        return;
      }

      const newWidth = container.clientWidth;
      const newHeight = container.clientHeight;
      const widthDiff = Math.abs(newWidth - containerSizeRef.current.width);
      const heightDiff = Math.abs(newHeight - containerSizeRef.current.height);

      if (widthDiff > 5 || heightDiff > 5) {
        if (resizeTimeoutRef.current) {
          clearTimeout(resizeTimeoutRef.current);
        }

        resizeTimeoutRef.current = setTimeout(() => {
          if (!didUnmount && mapRef.current) {
            containerSizeRef.current = { width: newWidth, height: newHeight };
            mapRef.current.resize();
          }
        }, 150);
      }
    };

    const ro = new ResizeObserver(handleResize);
    ro.observe(container);
    tryInit();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && mapRef.current) {
        recoverMapView(mapRef.current);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      didUnmount = true;
      ro.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (resizeTimeoutRef.current) {
        clearTimeout(resizeTimeoutRef.current);
      }
      if (basemapTimeoutRef.current !== null) {
        clearTimeout(basemapTimeoutRef.current);
        basemapTimeoutRef.current = null;
      }
      if (mousemoveRafRef.current) {
        cancelAnimationFrame(mousemoveRafRef.current);
        mousemoveRafRef.current = null;
      }
      if (popupRef.current) {
        popupRef.current.remove();
        popupRef.current = null;
      }
      painterRef.current?.dispose();
      painterRef.current = null;
      if (mapRef.current) {
        try {
          mapRef.current.remove();
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : "Map removal failed";
          console.warn("[MapLibreMap] error removing map", err);
          trackError("map_removal_failed", errMsg);
        }
        mapRef.current = null;
      }
      setZipStyle(0);
      interactionsSetup.current = false;
    };
  }, [createAndInitializeMap, recoverMapView]);

  useEffect(() => {
    const map = mapRef.current;
    if (!isMapReady || !map || !navigationView) return;
    const { lat, lng, zoom } = navigationView;
    const center: [number, number] | undefined = lat !== undefined && lng !== undefined ? [lng, lat] : undefined;
    if (!center || zoom === undefined) {
      const padding = mapContainer.current ? getDynamicPadding(mapContainer.current) : 40;
      map.fitBounds(DEFAULT_BOUNDS, { padding, duration: 0 }, { reset: true });
    }
    if (center || zoom !== undefined) {
      map.jumpTo({ ...(center ? { center } : {}), ...(zoom !== undefined ? { zoom } : {}) });
    }
  }, [isMapReady, navigationView, getDynamicPadding]);

  // Paint the choropleth: feature-state only; the paint expression is constant.
  useEffect(() => {
    const painter = painterRef.current;
    if (!zipStyle || !painter) return;
    if (!classSource) {
      // A replacement style still needs the previous colours while a new metric downloads.
      if (lastClassSourceRef.current) painter.schedule(lastClassSourceRef.current);
      return;
    }
    lastClassSourceRef.current = classSource;
    const ticket = metricSwitchTicket(selectedMetric);
    painter.schedule(classSource, () => {
      if (selectedMetricRef.current !== selectedMetric) return;
      setHasPainted(true);
      onFullColour?.();
      finishMetricSwitch(ticket);
      trackOnce("map_first_colour", { metric: selectedMetric, value_ms: Math.round(performance.now()) });
    });
  }, [zipStyle, classSource, selectedMetric, onFullColour]);

  // Build outliers from the snapshot; the toggle only changes visibility.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !zipStyle || !coreStore) return;
    const src = map.getSource(OUTLIER_SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const { lng, lat } = coreStore.anchors();
    const features: PointFC["features"] = [];
    for (let row = 0; row < coreStore.n; row++) {
      const cls = coreStore.valueAt("lisa", row);
      if ((cls !== 3 && cls !== 4) || Number.isNaN(lng[row]) || Number.isNaN(lat[row])) continue;
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lng[row], lat[row]] },
        properties: { zip: coreStore.zips[row], cls },
      });
    }
    src.setData({ type: "FeatureCollection", features });
  }, [zipStyle, coreStore]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !zipStyle || !map.getLayer(OUTLIER_LAYER)) return;
    map.setLayoutProperty(OUTLIER_LAYER, "visibility", showLisa ? "visible" : "none");
  }, [zipStyle, showLisa]);

  // ZIP number labels, refreshed on view change above LABEL_MIN_ZOOM. Filters
  // on the anchor point (where the label is drawn), not the bbox, so it does not
  // depend on the bbox columns passing their scale check.
  const labelBuild = useCallback(() => {
    const map = mapRef.current;
    const s = propsRef.current.coreStore;
    if (!map || !s) return;
    const src = map.getSource(LABEL_SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    if (map.getZoom() < LABEL_MIN_ZOOM) {
      if (labelCountRef.current !== 0) {
        src.setData(EMPTY_FC);
        labelCountRef.current = 0;
      }
      return;
    }

    const b = map.getBounds();
    const west = b.getWest() - LABEL_MARGIN_DEG;
    const east = b.getEast() + LABEL_MARGIN_DEG;
    const south = b.getSouth() - LABEL_MARGIN_DEG;
    const north = b.getNorth() + LABEL_MARGIN_DEG;

    const anchors = s.anchors();
    const features: PointFC["features"] = [];
    for (let row = 0; row < s.n; row++) {
      // NaN (no anchor) fails both comparisons.
      const lng = anchors.lng[row];
      if (!(lng >= west && lng <= east)) continue;
      const lat = anchors.lat[row];
      if (!(lat >= south && lat <= north)) continue;
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lng, lat] },
        properties: { zip: s.zips[row] },
      });
    }
    src.setData({ type: "FeatureCollection", features });
    labelCountRef.current = features.length;
  }, []);

  const labelBuildRef = useRef(labelBuild);
  useEffect(() => { labelBuildRef.current = labelBuild; }, [labelBuild]);
  // The snapshot can land after the first moveend, so build once when it does.
  useEffect(() => { if (zipStyle && coreStore) labelBuild(); }, [zipStyle, coreStore, labelBuild]);

  // The hover handler only rebuilds the popup when the ZIP under the cursor changes, so a
  // metric switch under a still cursor has to rebuild it here.
  useEffect(() => {
    const zip = hoveredZipRef.current;
    if (!zip || !popupRef.current?.isOpen()) return;
    const row = store?.hasMetricPack(selectedMetric) ? store.get(zip) : null;
    if (row) {
      popupRef.current.setDOMContent(createMetricPopupContent(row, selectedMetric));
      return;
    }
    popupRef.current.remove();
    const map = mapRef.current;
    if (map?.getSource(HL_SOURCE)) {
      map.setFeatureState({ source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id: zip }, { hovered: false });
    }
    hoveredZipRef.current = null;
  }, [selectedMetric, store]);

  // Selection follows the open panel; searching only controls camera movement.
  useEffect(() => {
    if (!zipStyle || !mapRef.current) return;
    const map = mapRef.current;
    if (!map.getSource(HL_SOURCE)) return;

    // Clear previous highlight
    if (highlightedZipRef.current && highlightedZipRef.current !== selectedZip) {
      map.setFeatureState(
        { source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id: highlightedZipRef.current },
        { highlighted: false }
      );
    }

    if (selectedZip) {
      map.setFeatureState(
        { source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id: selectedZip },
        { highlighted: true }
      );
    }
    highlightedZipRef.current = selectedZip ?? null;
  }, [zipStyle, selectedZip]);

  useEffect(() => {
    if (!isMapReady || !mapRef.current || !searchZip) return;
    const target = coreStore?.get(searchZip);
    if (!target) return;
    const map = mapRef.current;
    const { longitude, latitude } = target;
    if (longitude !== null && latitude !== null && Number.isFinite(longitude) && Number.isFinite(latitude)) {
      map.flyTo({ center: [longitude, latitude], zoom: 10, duration: 1500 });
    }
  }, [isMapReady, searchZip, searchTrigger, coreStore]);


  useEffect(() => {
    const map = mapRef.current;
    if (!zipStyle || !map || !map.getSource(HL_SOURCE)) return;
    const target = { source: HL_SOURCE, sourceLayer: SOURCE_LAYER };
    for (const id of metroZipsRef.current) map.setFeatureState({ ...target, id }, { metro: false });
    const zips = metroHighlight?.zips ?? [];
    for (const id of zips) map.setFeatureState({ ...target, id }, { metro: true });
    metroZipsRef.current = zips;
  }, [zipStyle, metroHighlight]);

  useEffect(() => {
    const map = mapRef.current;
    if (isMapReady && map && metroHighlight?.bounds) {
      const padding = mapContainer.current ? getDynamicPadding(mapContainer.current) : 40;
      map.fitBounds(metroHighlight.bounds, { padding, duration: 1500, maxZoom: 11 });
    }
  }, [isMapReady, metroHighlight, getDynamicPadding]);

  // The mask repaints metro members in their own colour, so it needs their class on HL_SOURCE.
  useEffect(() => {
    const map = mapRef.current;
    const source = classSource ?? lastClassSourceRef.current;
    if (!zipStyle || !map || !source || !map.getSource(HL_SOURCE)) return;
    for (const id of metroHighlight?.zips ?? []) {
      map.setFeatureState({ source: HL_SOURCE, sourceLayer: SOURCE_LAYER, id }, { k: source.classOf(id) });
    }
  }, [zipStyle, metroHighlight, classSource]);

  const handleResetBounds = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const container = mapContainer.current;
    const padding = container ? getDynamicPadding(container) : 40;
    map.fitBounds(DEFAULT_BOUNDS, { padding, duration: 1000 }, { reset: true });
  }, [getDynamicPadding]);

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
      {isMapReady && !error && navGroupEl && createPortal(
        <button
          type="button"
          onClick={handleResetBounds}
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
      {/* Only while there is nothing to look at: `isLoading` also goes true for the
          background full-data refresh, over an already-working map. */}
      {((isLoading && !hasData && !hasPainted) || !isMapReady || error) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/80 z-10">
          {error ? (
            <div role="alert" className="text-red-500 px-6 text-center">
              <p className="font-bold">{error}</p>
              <button className="mt-2 underline" onClick={() => window.location.reload()}>Retry map</button>
            </div>
          ) : (
            <>
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary" />
              {/* Always captioned: `phase` only exists once the snapshot worker reports,
                  and the wait on the map style before that is the longest one. */}
              <div className="w-56 flex flex-col items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {/* `||`, not `??`: the worker reports an empty phase string
                      before it has a stage to name, and `??` let that through
                      as a blank caption. */}
                  {loadingProgress?.phase || "Loading map…"}
                </span>
                {loadingProgress?.total ? (
                  <>
                    <div
                      className="w-full h-1.5 rounded-full bg-muted overflow-hidden"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={loadingProgress.total}
                      aria-valuenow={loadingProgress.processed ?? 0}
                      aria-label="Loading housing data"
                    >
                      <div
                        className="h-full bg-primary transition-[width] duration-200"
                        style={{
                          width: `${Math.min(100, Math.round(((loadingProgress.processed ?? 0) / loadingProgress.total) * 100))}%`,
                        }}
                      />
                    </div>
                    {/* The worker counts the snapshot's COLUMNS as it transposes them, not
                        ZIPs — every column covers every ZIP. This said "of 50 ZIP codes". */}
                    <span className="text-[10px] tabular-nums text-muted-foreground/80">
                      {(loadingProgress.processed ?? 0).toLocaleString()} of {loadingProgress.total.toLocaleString()} columns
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
