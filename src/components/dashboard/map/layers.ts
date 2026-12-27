import type { ExpressionSpecification as Expression, GeoJSONSource, LayerSpecification, Map } from "maplibre-gl";
import {
  ZIP_SOURCE, SOURCE_LAYER, FILL, classPaintExpression, classOpacityExpression, outlierColorExpression,
} from "@/lib/choropleth-painter";
import { dataUrl } from "@/lib/data-url";
import type { ZipTable } from "@/lib/zip-table";

export const HL_SOURCE = "zips-hl";
export const OUTLIER_LAYER = "zip-outliers-dots";
/** The ZIP in the panel, and the one it is compared with. */
export const OUTLINES = { highlighted: "#0086B3", compared: "#D9480F" } as const;
const LABELS = "zip-labels";
const OUTLIERS = "zip-outliers";
const LABEL_ZOOM = 9.5;
const EMPTY: GeoJSON.FeatureCollection<GeoJSON.Point> = { type: "FeatureCollection", features: [] };

const zoom = (...stops: (number | Expression)[]): Expression => ["interpolate", ["linear"], ["zoom"], ...stops];
const active = (key: string): Expression => ["boolean", ["feature-state", key], false];
const opacity = (condition: Expression): Expression => ["case", condition, 1, 0];

function line(id: string, color: string | Expression, widths: (number | Expression)[],
  alpha: Expression, source = HL_SOURCE): LayerSpecification {
  const [low, medium, high, max] = widths;
  return {
    id, type: "line", source, "source-layer": SOURCE_LAYER,
    paint: {
      "line-color": color,
      "line-width": zoom(3, low, 6, medium, 10, high, 12, max),
      "line-opacity": alpha,
    },
  };
}

function zipLayers(): LayerSpecification[] {
  const metro = opacity(active("metro"));
  const compared = active("compared");
  const selected: Expression = ["any", active("highlighted"), compared];
  const width = (selection: number, hover: number): Expression => ["case", selected, selection, hover];
  return [
    {
      id: FILL, type: "fill", source: ZIP_SOURCE, "source-layer": SOURCE_LAYER,
      paint: { "fill-color": classPaintExpression() as Expression, "fill-opacity": classOpacityExpression() },
    },
    // The mask covers both halves of interior strokes and half of each outer stroke.
    // Double the outer widths and turn off antialiasing to avoid seams.
    line("zips-metro-halo", "#ffffff", [8, 10, 12, 14], metro),
    line("zips-metro-line", "#0086B3", [4, 6, 8, 10], metro),
    {
      id: "zips-metro-mask", type: "fill", source: HL_SOURCE, "source-layer": SOURCE_LAYER,
      paint: { "fill-color": classPaintExpression() as Expression, "fill-opacity": metro, "fill-antialias": false },
    },
    line("zips-selection-halo", "#ffffff", [5, 6, 7, 8], opacity(selected)),
    // Hold border darkening at z4's 4.8% (13.7% at z2 otherwise). Recompute if widths change.
    line("zips-border", "rgba(0,0,0,0.15)", [0.3, 0.6, 1.5, 2], zoom(2, 0.33, 3, 0.67, 4, 1), ZIP_SOURCE),
    line("zips-highlight",
      ["case", active("highlighted"), OUTLINES.highlighted, compared, OUTLINES.compared, "#1f2937"],
      [width(2, 1.2), width(3, 1.8), width(4, 2.5), width(5, 3)], opacity(["any", selected, active("hovered")])),
    {
      id: OUTLIER_LAYER, type: "circle", source: OUTLIERS, layout: { visibility: "none" },
      paint: {
        "circle-color": outlierColorExpression() as Expression,
        "circle-radius": zoom(3, 4, 7, 6, 12, 9),
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
        "circle-opacity": 0.95,
      },
    },
    {
      id: "zips-labels", type: "symbol", source: LABELS, minzoom: LABEL_ZOOM,
      layout: {
        "text-field": ["get", "zip"],
        "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
        "text-size": zoom(9, 10, 12, 14),
        "text-allow-overlap": false,
        "text-padding": 8,
      },
      paint: {
        "text-color": "#1E40AF",
        "text-halo-color": "rgba(255,255,255,0.95)",
        "text-halo-width": 1.5,
      },
    },
  ];
}

export function installZipLayers(map: Map) {
  const layers = map.getStyle().layers;
  for (const layer of layers) {
    if (layer.type !== "symbol" || !layer.layout?.["text-field"]) continue;
    try {
      map.setPaintProperty(layer.id, "text-halo-color", "rgba(255,255,255,0.95)");
      map.setPaintProperty(layer.id, "text-halo-width", 1);
      map.setPaintProperty(layer.id, "text-halo-blur", 0.2);
    } catch (err) {
      console.warn(`[Map] Could not update label contrast for ${layer.id}`, err);
    }
  }
  // At 4x CPU the fill on zips alone took 0.45 s per switch. With five highlight layers it took 3.2-4.3 s.
  // Keep the highlights on zips-hl so the fill is the only layer reading state on zips.
  const url = `pmtiles://${dataUrl("us_zip_codes.pmtiles")}`;
  for (const id of [ZIP_SOURCE, HL_SOURCE]) {
    map.addSource(id, { type: "vector", url, promoteId: "ZCTA5CE20" });
  }
  const before = ["boundary_state", "watername_ocean"].find(id => layers.some(layer => layer.id === id));
  for (const layer of zipLayers()) {
    if (layer.id === "zips-selection-halo") {
      // Tile clipping would duplicate polygon labels. Points also keep tiny outliers visible.
      for (const id of [LABELS, OUTLIERS]) map.addSource(id, { type: "geojson", data: EMPTY });
    }
    if (layer.type === "circle" || layer.type === "symbol") map.addLayer(layer);
    else map.addLayer(layer, before);
  }
}

function setPoints(source: GeoJSONSource, store: ZipTable, bounds?: ReturnType<Map["getBounds"]>) {
  // Include points just outside the viewport so labels are placed before a pan brings them in.
  const margin = 0.25;
  const west = (bounds?.getWest() ?? 0) - margin;
  const east = (bounds?.getEast() ?? 0) + margin;
  const south = (bounds?.getSouth() ?? 0) - margin;
  const north = (bounds?.getNorth() ?? 0) + margin;
  const { lng, lat } = store.anchors();
  const features: typeof EMPTY.features = [];
  for (let row = 0; row < store.n; row++) {
    let properties;
    if (bounds) {
      if (!(lng[row] >= west && lng[row] <= east && lat[row] >= south && lat[row] <= north)) continue;
      properties = { zip: store.zips[row] };
    } else {
      const cls = store.valueAt("lisa", row);
      if ((cls !== 3 && cls !== 4) || Number.isNaN(lng[row]) || Number.isNaN(lat[row])) continue;
      properties = { zip: store.zips[row], cls };
    }
    features.push({
      type: "Feature", geometry: { type: "Point", coordinates: [lng[row], lat[row]] }, properties,
    });
  }
  source.setData({ type: "FeatureCollection", features });
  return features.length;
}

export function pointLayers(map: Map) {
  let labelCount = 0;
  function labels(store: ZipTable | null) {
    if (!store) return;
    const source = map.getSource<GeoJSONSource>(LABELS);
    if (!source) return;
    if (map.getZoom() >= LABEL_ZOOM) labelCount = setPoints(source, store, map.getBounds());
    else if (labelCount) {
      source.setData(EMPTY);
      labelCount = 0;
    }
  }
  function update(store: ZipTable) {
    const source = map.getSource<GeoJSONSource>(OUTLIERS);
    if (source) setPoints(source, store);
    labels(store);
  }
  return { labels, update };
}
