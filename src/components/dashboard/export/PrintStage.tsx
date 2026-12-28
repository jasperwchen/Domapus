import { captureMapCanvas } from "@/lib/map-capture";
import { BASEMAP_STYLE, withoutTransportation } from "@/lib/basemap";
import { useEffect, useRef, useMemo, forwardRef, useImperativeHandle, useState, createRef } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "@/lib/maplibre-worker";
import { ZipData } from "../map/types";
import { addPMTilesProtocol } from "@/lib/pmtiles-protocol";
import { trackError } from "@/lib/analytics";
import { getMetricLabel } from "@/lib/metrics";
import { dataUrl } from "@/lib/data-url";
import { CHOROPLETH_COLORS, NO_DATA_COLOR } from "@/lib/choropleth";
import { classify } from "@/lib/class-source";
import { classPaintExpression, FULL_OPACITY } from "@/lib/choropleth-painter";
import { hasLegendBreaks, NO_DATA_LABEL, tickAt } from "@/lib/legend-format";
import { fetchDataDates, formatPeriod, formatPeriodDay } from "@/lib/data-dates";
import { useLatest } from "@/hooks/use-latest";

const STAGE_W = 1200;
const STAGE_H = 900;
const SCALE = 3;
const px = (units: number) => units * SCALE;
export const EXPORT_CANVAS_W = px(STAGE_W);
export const EXPORT_CANVAS_H = px(STAGE_H);

const FONT_STACK = '"Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const font = (size: number, weight = 400) => `${weight} ${size}px ${FONT_STACK}`;
const INK = "#0F172A";
const MUTED = "#64748B";
const PANEL = "#FFFFFF";
const LINK = "#0C82A5";
const HAIRLINE = "#D8DEE7";
const border = `1px solid ${HAIRLINE}`;
const pad = 32;
const inset = { w: 216, h: 168, labelH: 20, gap: 10, margin: 14 };
const insetHeight = inset.labelH + inset.h + inset.margin;
const brand = {
  url: "https://jasperwchen.github.io/Domapus/", logo: `${import.meta.env.BASE_URL}Logo.svg`,
  size: 54, gap: 10,
};

function drawCompass(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = MUTED;
  ctx.beginPath();
  ctx.moveTo(17, 45);
  ctx.lineTo(24, 65);
  ctx.lineTo(31, 45);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#DC2626";
  ctx.beginPath();
  ctx.moveTo(24, 23);
  ctx.lineTo(17, 45);
  ctx.lineTo(31, 45);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = INK;
  ctx.font = font(12, 600);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("N", 24, 10);
  ctx.restore();
}
export interface PrintStageProps {
  zhviPeriod?: string | null;
  filteredData: ZipData[];
  selectedMetric: string;
  breaks: readonly number[] | null;
  scaleLabel?: string | null;
  regionScope: "national" | "state" | "metro";
  regionName: string;
  includeLegend: boolean;
  includeTitle: boolean;
  showCities?: boolean;
  onReady?: () => void;
  onLoading?: () => void;
  onError?: (message: string) => void;
}

export interface ExportLink {
  x: number; y: number; w: number; h: number; url: string;
}

export interface ExportRender {
  canvas: HTMLCanvasElement;
  links: ExportLink[];
  period: string | null;
}

export interface PrintStageRef {
  exportToCanvas: () => Promise<ExportRender>;
}

type FooterSegment = { text: string; url?: string };

const SOURCE_SEGMENTS: FooterSegment[] = [
  { text: "Data: " },
  { text: "Redfin", url: "https://www.redfin.com/news/data-center/" },
  { text: " & " },
  { text: "Zillow", url: "https://www.zillow.com/research/data/" },
];

type Bounds = [[number, number], [number, number]];
function mapSpec(key: string) {
  return { key, host: createRef<HTMLDivElement>(), zips: new Set<string>(), bounds: null as Bounds | null };
}
type MapSpec = ReturnType<typeof mapSpec>;

function mapSpecs(rows: ZipData[], metric: string, national: boolean) {
  const main = mapSpec("main");
  const states = { AK: mapSpec("alaska"), HI: mapSpec("hawaii") };
  const specs = [main, states.AK, states.HI];
  let period: string | null = null;
  for (const row of rows) {
    const { longitude: lng, latitude: lat, period_end, zipCode } = row;
    if (period_end && (!period || period_end > period)) period = period_end;
    const state = row.state?.toUpperCase();
    const spec = state === "AK" || state === "HI" ? states[state] : main;
    if (national) spec.zips.add(zipCode);
    else main.zips.add(zipCode);

    // Missing data in PR and USVI distorts the fit. Skip Aleutians across the antimeridian too.
    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (!Number.isFinite(row[metric as keyof ZipData]) || (state === "AK" && lng >= 0)) continue;
    const [low, high] = spec.bounds ??= [[lng, lat], [lng, lat]];
    low[0] = Math.min(low[0], lng - 0.15);
    low[1] = Math.min(low[1], lat - 0.15);
    high[0] = Math.max(high[0], lng + 0.15);
    high[1] = Math.max(high[1], lat + 0.15);
  }
  if (!national) main.bounds ??= states.AK.bounds ?? states.HI.bounds;
  return { period, specs: specs.filter(spec => spec === main || (national && spec.bounds)) };
}

function scaleSuffix(ratio: number) {
  if (!Number.isFinite(ratio) || ratio <= 0) return "";
  const decimals = Number(ratio < 10) + Number(ratio < 1);
  return ` · ${ratio.toFixed(decimals)}× scale`;
}

function box(x: number, y: number, w: number, h: number) {
  return { x, y, w, h };
}
type Box = ReturnType<typeof box>;
function run(text: string, x: number, y: number, h: number, size: number, weight = 400, color = MUTED) {
  return { text, x, y, h, size, weight, color };
}
type Run = ReturnType<typeof run>;

/** The two header lines. The title on the left and the name on the right share their levels. */
function heading(large: string, small: string, x: number) {
  return [run(large, x, pad, 32, 27, 700, INK), run(small, x, 66, 20, 15)];
}

function measureName(name: string) {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return name.length * 11 * 0.55;
  ctx.font = font(11, 600);
  return ctx.measureText(name).width;
}

function scene(props: PrintStageProps, specs: MapSpec[], ratios: number[], period: string | null,
               keyLabel: string, nameWidth: number) {
  const { includeTitle, includeLegend, regionName, selectedMetric, breaks } = props;
  const format = selectedMetric.startsWith("zhvi") ? formatPeriod : formatPeriodDay;
  const date = period ? `Data through ${format(period)}` : "";
  const title = includeTitle ? heading(`${getMetricLabel(selectedMetric)} by ZIP Code`,
    date ? `${regionName}   ·   ${date}` : regionName, pad) : [];
  const name = heading("Domapus", "Housing Market Analysis", 0);
  // The key belongs below the frame. A floating key covered 148 to 164 Florida ZIPs.
  const rowH = includeLegend ? 30 : 20;
  const top = pad + 76;
  const band = STAGE_H - pad - rowH;
  const bottom = band - 12;
  const main = box(pad, top, STAGE_W - 2 * pad, bottom - top);
  const compass = box(STAGE_W - pad - 20 - 48, top + 20, 48, 72);
  const insets = specs.slice(1).map(({ key, host }, i) => {
    const x = pad + inset.margin + i * (inset.w + inset.gap);
    const y = bottom - insetHeight;
    const label = run(key.toUpperCase() + scaleSuffix(ratios[i]), x + 7, y, inset.labelH, 10, 600);
    return { ...box(x, y, inset.w, inset.labelH + inset.h), key, host, label };
  });
  const bar = box(pad + nameWidth + 12, band, 300, 12);
  const swatch = box(bar.x + bar.w + 20, band + (rowH - 11) / 2, 11, 11);
  const legend = includeLegend && hasLegendBreaks(breaks) ? {
    name: run(keyLabel, pad, band, rowH, 11, 600, INK), nameWidth, bar, swatch,
    ticks: tickAt(breaks, 5, selectedMetric).map(({ pos, label }) =>
      run(label, pos, band + bar.h + 5, 13, 10, 600)),
    missing: run(NO_DATA_LABEL, swatch.x + swatch.w + 6, band, rowH, 10),
  } : null;
  const segments = [...SOURCE_SEGMENTS];
  if (date && !includeTitle) segments.unshift({ text: `${date}   ·   ` });
  const footer = { segments, y: band + (rowH - 20) / 2, h: 20, size: 12, right: pad };
  return { title, name, main, compass, insets, legend, footer, period };
}
type Scene = ReturnType<typeof scene>;

async function exportToCanvas(figure: Scene, maps: LiveMap[]): Promise<ExportRender> {
  const canvas = document.createElement("canvas");
  canvas.width = EXPORT_CANVAS_W;
  canvas.height = EXPORT_CANVAS_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not get 2D context");
  const logo = new Image();
  logo.src = brand.logo;
  const logoReady = logo.decode();
  const { main, compass, insets, legend, footer, period } = figure;
  const images = await Promise.all(["main", ...insets.map(item => item.key)].map(async (key, i) => {
    const map = maps[i]?.map;
    if (map) return captureMapCanvas(map);
    const name = key[0].toUpperCase() + key.slice(1);
    throw new Error(`Could not capture ${i ? name : key} map: map is not initialized`);
  }));
  await logoReady;
  const rect = ({ x, y, w, h }: Box) => [px(x), px(y), px(w), px(h)] as const;
  const fill = (area: Box, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(...rect(area));
  };
  const text = (line: Run, bar?: Box) => {
    ctx.fillStyle = line.color;
    ctx.font = font(px(line.size), line.weight);
    ctx.textAlign = bar ? "center" : "left";
    let x = line.x;
    if (bar) {
      const half = ctx.measureText(line.text).width / 2 / SCALE;
      x = Math.min(Math.max(bar.x + x * bar.w, bar.x + half), bar.x + bar.w - half);
    }
    ctx.fillText(line.text, px(x), px(line.y + line.h / 2));
  };
  ctx.textBaseline = "middle";
  ctx.strokeStyle = HAIRLINE;
  ctx.lineWidth = SCALE * 0.5;
  fill(box(0, 0, STAGE_W, STAGE_H), PANEL);
  figure.title.forEach(line => text(line));
  const nameWidth = Math.max(...figure.name.map(line => {
    ctx.font = font(px(line.size), line.weight);
    return ctx.measureText(line.text).width / SCALE;
  }));
  const nameX = STAGE_W - pad - nameWidth;
  const logoBox = box(nameX - brand.gap - brand.size, pad, brand.size, brand.size);
  ctx.drawImage(logo, ...rect(logoBox));
  figure.name.forEach(line => text({ ...line, x: nameX }));
  fill(main, "#F8FAFC");
  ctx.drawImage(images[0], ...rect(main));
  ctx.strokeRect(...rect(main));
  drawCompass(ctx, px(compass.x), px(compass.y), SCALE);
  insets.forEach((frame, i) => {
    const { x, y, w, h, label } = frame;
    fill(frame, PANEL);
    ctx.drawImage(images[i + 1], ...rect(box(x, y + label.h, w, h - label.h)));
    ctx.strokeRect(...rect(frame));
    ctx.beginPath();
    ctx.moveTo(px(x), px(y + label.h));
    ctx.lineTo(px(x + w), px(y + label.h));
    ctx.stroke();
    text(label);
  });
  if (legend) {
    const { bar, swatch } = legend;
    text(legend.name);
    const width = bar.w / CHOROPLETH_COLORS.length;
    CHOROPLETH_COLORS.forEach((color, i) => {
      ctx.fillStyle = color;
      // Overlap by one device pixel to avoid seams between fractional widths.
      ctx.fillRect(px(bar.x + i * width), px(bar.y), px(width) + 1, px(bar.h));
    });
    ctx.strokeRect(...rect(bar));
    legend.ticks.forEach(tick => text(tick, bar));
    fill(swatch, NO_DATA_COLOR);
    ctx.strokeRect(...rect(swatch));
    text(legend.missing);
  }
  const [x0, y0, , h0] = rect(logoBox);
  const links: ExportLink[] = [{ ...box(x0, y0, px(STAGE_W - pad) - x0, h0), url: brand.url }];
  ctx.font = font(px(footer.size));
  ctx.textAlign = "left";
  const widths = footer.segments.map(segment => ctx.measureText(segment.text).width);
  let x = px(STAGE_W - footer.right) - widths.reduce((a, b) => a + b, 0);
  footer.segments.forEach(({ text, url }, i) => {
    ctx.fillStyle = url ? LINK : MUTED;
    ctx.fillText(text, x, px(footer.y + footer.h / 2));
    if (url) links.push({ ...box(x, px(footer.y), widths[i], px(footer.h)), url });
    x += widths[i];
  });
  return { canvas, links, period };
}

const MAIN_PAD = 24;
const mercX = (lng: number) => (lng + 180) / 360;
const mercY = (lat: number) =>
  (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;

function mainPadding(bounds: Bounds, w: number, h: number, reserveBottom: number) {
  if (reserveBottom <= 0) return MAIN_PAD;
  const dx = mercX(bounds[1][0]) - mercX(bounds[0][0]);
  const dy = mercY(bounds[0][1]) - mercY(bounds[1][1]);
  if (!(dx > 0) || !(dy > 0)) return MAIN_PAD;
  const slack = (h - MAIN_PAD * 2) - ((w - MAIN_PAD * 2) * dy) / dx;
  if (slack <= 0) return MAIN_PAD;
  return {
    top: MAIN_PAD, right: MAIN_PAD, left: MAIN_PAD,
    bottom: MAIN_PAD + Math.min(slack, reserveBottom),
  };
}

type LiveMap = {
  map: maplibregl.Map;
  spec: MapSpec;
  cities: string[];
  painted?: Map<string, number>;
};

function fit({ map, spec }: LiveMap, { main, insets }: Scene) {
  map.resize();
  if (!spec.bounds) return;
  // Use only spare height to keep Texas clear of the insets. Hawaii needs zoom 6.3.
  const primary = spec.key === "main";
  const padding = primary ? mainPadding(spec.bounds, main.w, main.h, insets.length ? insetHeight : 0) : 10;
  map.fitBounds(spec.bounds, { padding, animate: false, maxZoom: primary ? 12 : 7 });
}

function addLayers({ map, spec, cities }: LiveMap, showCities: boolean) {
  for (const layer of map.getStyle()?.layers ?? []) {
    const { id } = layer;
    const city = id.includes("place_city");
    if (city) cities.push(id);
    const water = "source-layer" in layer && layer["source-layer"] === "water";
    const visible = city ? showCities : water || /boundary_country|boundary_state/.test(id);
    map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  }
  map.addSource("zips", {
    type: "vector", url: `pmtiles://${dataUrl("us_zip_codes.pmtiles")}`, promoteId: "ZCTA5CE20",
  });
  const filter: maplibregl.FilterSpecification = ["in", ["get", "ZCTA5CE20"], ["literal", [...spec.zips]]];
  const source = { source: "zips", "source-layer": "us_zip_codes", filter };
  // Quantile ties make MapLibre reject a step expression. Use the live map's class match.
  map.addLayer({
    ...source, id: "zips-fill", type: "fill",
    paint: { "fill-color": classPaintExpression() as unknown as string, "fill-opacity": FULL_OPACITY },
  }, cities[0]);
  map.addLayer({
    ...source, id: "zips-border", type: "line",
    paint: { "line-color": "rgba(0,0,0,0.1)", "line-width": 0.5 },
  }, cities[0]);
}

function paint(live: LiveMap, classes: Map<string, number>) {
  if (live.painted === classes) return;
  live.painted = classes;
  for (const id of live.spec.zips) {
    const k = classes.get(id);
    if (k !== undefined) live.map.setFeatureState({ source: "zips", sourceLayer: "us_zip_codes", id }, { k });
  }
  live.map.triggerRepaint();
}

export const PrintStage = forwardRef<PrintStageRef, PrintStageProps>((props, ref) => {
  const { filteredData, selectedMetric, regionScope, regionName, breaks, scaleLabel, zhviPeriod } = props;
  const container = useRef<HTMLDivElement>(null);
  const compassRef = useRef<HTMLCanvasElement>(null);
  const maps = useRef<LiveMap[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [scale, setScale] = useState(1);
  const [fetched, setFetched] = useState<string | null>(null);
  const [ratios, setRatios] = useState<number[]>([]);
  const national = regionScope === "national";
  const cities = !!props.showCities && !national;
  const scaleOk = hasLegendBreaks(breaks);
  const { specs, period } = useMemo(() => mapSpecs(filteredData, selectedMetric, national),
    [filteredData, selectedMetric, national]);
  const classes = useMemo(() => {
    const values = new Map<string, number>();
    if (scaleOk) for (const row of filteredData) {
      const value = row[selectedMetric as keyof ZipData];
      if (typeof value === "number" && Number.isFinite(value)) values.set(row.zipCode, classify(value, breaks));
    }
    return values;
  }, [filteredData, selectedMetric, breaks, scaleOk]);

  useEffect(() => {
    if (zhviPeriod !== undefined) return;
    let active = true;
    fetchDataDates().then(dates => {
      if (active) setFetched(dates.zhvi_period_end ?? dates.period_end);
    }).catch(() => { /* Omit unknown dates. */ });
    return () => { active = false; };
  }, [zhviPeriod]);

  useEffect(() => {
    const ctx = compassRef.current?.getContext("2d");
    if (ctx) drawCompass(ctx, 0, 0, SCALE);
    const parent = container.current!.parentElement!;
    const resize = () => setScale(Math.min(parent.clientWidth / STAGE_W, parent.clientHeight / STAGE_H));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  const zillow = zhviPeriod === undefined ? fetched : zhviPeriod;
  const date = selectedMetric.startsWith("zhvi") ? zillow : period;
  const keyLabel = getMetricLabel(selectedMetric) + (scaleLabel ? ` (${scaleLabel} scale)` : "");
  const nameWidth = useMemo(() => measureName(keyLabel), [keyLabel]);
  const figure = scene(props, specs, ratios, date, keyLabel, nameWidth);
  const latest = useLatest({ props, figure, classes, cities });
  useImperativeHandle(ref, () => ({
    exportToCanvas: () => exportToCanvas(latest.current.figure, maps.current),
  }), [latest]);

  useEffect(() => {
    addPMTilesProtocol();
    latest.current.props.onLoading?.();
    setLoaded(false);
    setRatios([]);
    if (!filteredData.length || !scaleOk) {
      latest.current.props.onReady?.();
      return;
    }

    const active = maps.current;
    const pending = new Set(specs);
    let stopped = false;
    const timeout = setTimeout(() => {
      for (const { key } of pending) fail(`The ${key} map took too long to load.`);
    }, 10_000);
    function fail(message: string) {
      if (stopped) return;
      stopped = true;
      clearTimeout(timeout);
      setLoaded(false);
      latest.current.props.onError?.(message);
    }

    for (const spec of specs) {
      if (stopped) break;
      const { key, host } = spec;
      let map: maplibregl.Map;
      try {
        if (!host.current) throw new Error();
        map = new maplibregl.Map({
          container: host.current, pixelRatio: key === "main" ? SCALE : 1,
          interactive: false, attributionControl: false, fadeDuration: 0, renderWorldCopies: false,
          minZoom: 3, // PMTiles has no tiles below this zoom.
          canvasContextAttributes: { preserveDrawingBuffer: true },
        });
      } catch {
        fail(`Could not initialize the ${key} map.`);
        break;
      }
      const live: LiveMap = { spec, map, cities: [] };
      active.push(live);
      // MapLibre can reject paint via an error event without throwing.
      map.on("error", event => {
        const message = event?.error?.message ?? "unknown map error";
        if (/abort/i.test(message)) return;
        console.error(`[Export] ${key} map error:`, message);
        trackError("export_map_error", message);
        fail(`The ${key} map could not load. Check your connection and retry.`);
      });
      const initError = (error: unknown) => {
        console.error(`[Export] Error initializing map ${key}:`, error);
        trackError("export_map_init_error", error instanceof Error ? error.message : "Unknown export map error");
        fail(`Could not prepare the ${key} map.`);
      };
      const checkReady = () => {
        if (stopped || !pending.has(spec)) return;
        try {
          if (!map.isSourceLoaded("zips")) return;
          paint(live, latest.current.classes);
          if (stopped || !map.loaded() || !map.isStyleLoaded()) return;
          map.off("render", checkReady);
          pending.delete(spec);
          if (pending.size) return;
          clearTimeout(timeout);
          const zoom = active[0].map.getZoom?.();
          setRatios(active.slice(1).map(item => 2 ** (item.map.getZoom?.() - zoom) / SCALE));
          setLoaded(true);
          latest.current.props.onReady?.();
        } catch (error) {
          initError(error);
        }
      };
      map.once("load", () => {
        if (stopped) return;
        try {
          fit(live, latest.current.figure);
          addLayers(live, latest.current.cities);
          map.on("render", checkReady);
          map.triggerRepaint();
        } catch (error) {
          initError(error);
        }
      });
      map.setStyle(BASEMAP_STYLE, { transformStyle: withoutTransportation });
    }
    return () => {
      stopped = true;
      clearTimeout(timeout);
      active.forEach(({ map }) => map.remove());
      maps.current = [];
    };
  }, [specs, regionName, regionScope, filteredData.length, scaleOk, latest]);

  const { main, title, name, compass, insets, legend, footer } = figure;
  useEffect(() => {
    const primary = maps.current[0];
    if (loaded && primary?.spec.bounds) fit(primary, latest.current.figure);
  }, [loaded, main.w, main.h, latest]);

  useEffect(() => {
    if (loaded) for (const live of maps.current) {
      if (live.painted) paint(live, classes);
    }
  }, [loaded, classes]);

  useEffect(() => {
    if (!loaded) return;
    for (const live of maps.current) for (const id of live.cities) {
      try {
        live.map.setLayoutProperty(id, "visibility", cities ? "visible" : "none");
      } catch { /* A style reload can remove the layer. */ }
    }
  }, [loaded, cities]);

  return (
    <div className="w-full h-full flex items-center justify-center overflow-hidden bg-muted/10 select-none">
      <div ref={container} className="flex-shrink-0 origin-center rounded-md"
        onContextMenu={event => event.preventDefault()}
        style={{
          width: STAGE_W, height: STAGE_H, transform: `scale(${scale})`,
          boxShadow: "0 4px 24px rgba(15,23,42,0.14)", backgroundColor: PANEL,
          fontFamily: FONT_STACK, position: "relative",
        }}>
        {title.map((line, i) => (
          <div key={i} style={{ ...lineStyle(line), right: pad, whiteSpace: i ? "pre" : undefined }}>
            {line.text}
          </div>
        ))}
        <a href={brand.url} target="_blank" rel="noopener noreferrer"
          style={{ position: "absolute", top: pad, right: pad, display: "flex", gap: brand.gap, textDecoration: "none" }}>
          <img src={brand.logo} alt="" width={brand.size} height={brand.size} />
          <span>
            {name.map(line => (
              <span key={line.y} style={{ display: "block", ...typography(line), marginBottom: 2 }}>{line.text}</span>
            ))}
          </span>
        </a>
        <div style={{ ...position(main), background: "#F8FAFC", border, boxSizing: "border-box" }}>
          <div ref={specs[0].host} style={{ position: "absolute", inset: 0 }} />
          <canvas ref={compassRef} role="img" aria-label="Compass: north is up"
            width={px(compass.w)} height={px(compass.h)}
            style={{ ...position(compass), left: compass.x - main.x - 1, top: compass.y - main.y - 1,
              pointerEvents: "none" }} />
          {national && (
            <div style={{ position: "absolute", left: inset.margin - 1, bottom: inset.margin - 1,
              display: "flex", gap: inset.gap, zIndex: 10 }}>
              {insets.map(({ key, host, label, w, x }) => (
                <div key={key} style={{ background: PANEL, border }}>
                  <div style={{ ...typography(label), padding: `0 ${label.x - x}px`,
                    whiteSpace: "pre", borderBottom: border }}>{label.text}</div>
                  <div style={{ width: w, height: inset.h, overflow: "hidden", position: "relative" }}>
                    {/* Render at export size so Alaska fits above the tileset zoom floor. */}
                    <div ref={host} style={{ width: px(w), height: px(inset.h),
                      transform: `scale(${1 / SCALE})`, transformOrigin: "top left" }} />
                  </div>
                </div>
              ))}
            </div>
          )}
          {!loaded && (
            <div className="absolute inset-0 flex items-center justify-center bg-white/90 z-50 backdrop-blur-sm">
              <div className="flex flex-col items-center gap-3">
                {scaleOk ? (
                  <>
                    <div className="animate-spin rounded-full h-10 w-10 border-4 border-slate-200 border-t-cyan-600" />
                    <span className="text-sm font-medium text-slate-500">Rendering map…</span>
                  </>
                ) : (
                  <span className="text-sm font-medium text-slate-500">
                    Colour scale unavailable — the data manifest did not load.
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
        {legend && <Legend {...legend} />}
        <div style={{ position: "absolute", right: footer.right, top: footer.y, height: footer.h,
          lineHeight: `${footer.h}px`, fontSize: footer.size, color: MUTED, whiteSpace: "pre" }}>
          {footer.segments.map(({ text, url }, i) => url ? (
            <a key={i} href={url} target="_blank" rel="noopener noreferrer"
              style={{ color: LINK, textDecoration: "none" }}>{text}</a>
          ) : <span key={i}>{text}</span>)}
        </div>
      </div>
    </div>
  );
});

function position({ x, y, w, h }: Box): React.CSSProperties {
  return { position: "absolute", left: x, top: y, width: w, height: h };
}
function typography({ h, size, weight, color }: Run) {
  return { height: h, lineHeight: `${h}px`, fontSize: size, fontWeight: weight, color };
}
function lineStyle(line: Run): React.CSSProperties {
  return { position: "absolute", left: line.x, top: line.y, ...typography(line) };
}
function Legend({ name, nameWidth, bar, ticks, swatch, missing }: NonNullable<Scene["legend"]>) {
  return (
    <>
      <div style={{ ...lineStyle(name), width: nameWidth, whiteSpace: "pre", overflow: "hidden" }}>
        {name.text}
      </div>
      <div aria-hidden="true" style={{ ...position(bar), display: "flex", border, boxSizing: "border-box" }}>
        {CHOROPLETH_COLORS.map((color, i) => <div key={i} style={{ background: color, flex: 1 }} />)}
      </div>
      <div style={{ ...position(bar), top: ticks[0].y, height: ticks[0].h }}>
        {ticks.map(tick => (
          <span key={tick.x} style={{
            ...lineStyle(tick), left: `${tick.x * 100}%`, top: 0, transform: "translateX(-50%)",
            whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums",
          }}>{tick.text}</span>
        ))}
      </div>
      <div style={{ position: "absolute", left: swatch.x, top: missing.y, height: missing.h,
        display: "flex", alignItems: "center", gap: missing.x - swatch.x - swatch.w }}>
        <span style={{ width: swatch.w, height: swatch.h, boxSizing: "border-box",
          background: NO_DATA_COLOR, border, display: "inline-block" }} />
        <span style={{ fontSize: missing.size, color: missing.color }}>{missing.text}</span>
      </div>
    </>
  );
}
