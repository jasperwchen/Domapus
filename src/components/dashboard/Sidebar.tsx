import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { X, ArrowLeft, BarChart3, ChevronDown, Loader2 } from "lucide-react";
import { metricRows } from "./metric-rows";
import { MetricSkeleton, MetricValue } from "./MetricSkeleton";
import { Button } from "@/components/ui/button";
import { TrendTriangle, TREND_UP_CLASS, TREND_DOWN_CLASS } from "./TrendTriangle";
import { ZipData } from "./map/types";
import type { ZipTable } from "@/lib/zip-table";
import { certainty, formatChange, LISA_LABELS } from "./map/utils";
import type { Manifest } from "@/lib/manifest";
import { getStateName } from "@/lib/states";
import { METRICS, METRIC_GROUPS, type MetricInfo } from "@/lib/metrics";
import { useIsMobile } from "@/hooks/use-mobile";
import { formatRedfinWindow } from "@/lib/data-dates";
import { useMetroPageUrl } from "@/lib/landing-pages";
import { changeNote, missingReason, noSalesNote, oddValue, uncertaintyFor } from "@/lib/change-noise";
import { isEmbed } from "@/lib/embed";
import { loadHistory } from "@/lib/history";

const ZipComparison = lazy(() => import("./ZipComparison").then(m => ({ default: m.ZipComparison })));
// Keep the chart code off the first-paint path.
const Sparkline = lazy(() => import("./Sparkline").then(m => ({ default: m.Sparkline })));

interface SidebarProps {
  isOpen: boolean;
  zipData: ZipData | null;
  store: ZipTable | null;
  manifest: Manifest | null;
  onClose: () => void;
  selectedMetric: string;
  mode: "detail" | "compare";
  onModeChange: (mode: "detail" | "compare") => void;
  compareZip: ZipData | null;
  onCompareZipChange: (zip: ZipData | null) => void;
}

// Comparison needs 184 px fixed plus 56 px of padding, leaving about 11 characters for labels.
const MIN_W = 360;
const MAX_W = 720;
const DEFAULT_W = 384; // what `w-96` was
const WIDTH_KEY = "domapus:sidebar-width";

function clampWidth(px: number): number {
  return Math.min(Math.max(px, MIN_W), Math.min(MAX_W, Math.round(window.innerWidth * 0.5)));
}

// Initialize from localStorage to avoid a frame at the default width.
function useSidebarWidth(): [number, (px: number) => void] {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      return Number.isFinite(saved) && saved > 0 ? clampWidth(saved) : DEFAULT_W;
    } catch {
      return DEFAULT_W;
    }
  });

  const set = useCallback((px: number) => {
    const w = clampWidth(px);
    setWidth(w);
    try {
      localStorage.setItem(WIDTH_KEY, String(w));
    } catch {
      // Private mode, or storage disabled. The width still works this session.
    }
  }, []);

  // A window narrow enough to violate the cap must not leave the panel over it.
  useEffect(() => {
    const onResize = () => setWidth((w) => clampWidth(w));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return [width, set];
}

export function Sidebar({
  isOpen, zipData, store, manifest, onClose,
  selectedMetric, mode, onModeChange, compareZip, onCompareZipChange,
}: SidebarProps) {
  const isMobile = useIsMobile();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [width, setWidth] = useSidebarWidth();
  const [dragging, setDragging] = useState(false);

  const zipCode = zipData?.zipCode;

  // preventScroll keeps the mobile sheet controls from covering the ZIP number.
  useEffect(() => {
    if (isOpen && zipCode) headingRef.current?.focus({ preventScroll: true });
  }, [isOpen, zipCode]);

  if (!isOpen || !zipData) return null;

  if (!zipData.zipCode) {
    console.warn("[Sidebar] Invalid zipData: missing zipCode", zipData);
    return null;
  }

  const comparing = mode === "compare";

  return (
    <div
      className={`relative bg-dashboard-panel border-r border-dashboard-border shadow-lg flex flex-col h-full ${
        isMobile ? "w-full" : ""
      } ${dragging ? "select-none" : ""}`}
      style={isMobile ? undefined : { width }}
    >
      {!isMobile && <ResizeHandle width={width} onWidth={setWidth} onDragging={setDragging} />}
      <Header zipData={zipData} comparing={comparing} isMobile={isMobile} headingRef={headingRef}
        onClose={onClose} />

      <div className="flex flex-col flex-1 overflow-hidden min-h-0">
        <div key={mode} className={comparing
          ? "flex-1 overflow-y-auto px-4 py-3" : "flex-1 overflow-y-auto px-4 py-3 space-y-4"}>
          {comparing ? (
            <Suspense fallback={
              <div className="flex items-center justify-center h-32">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            }>
              <ZipComparison currentZip={zipData} compareZip={compareZip}
                onCompareZipChange={onCompareZipChange} store={store} manifest={manifest} />
            </Suspense>
          ) : (
            <Details zipData={store?.get(zipData.zipCode) ?? zipData} selectedMetric={selectedMetric} manifest={manifest} />
          )}
        </div>

        <div className="flex-none px-4 py-3 border-t border-dashboard-border bg-dashboard-panel">
          <Button variant={comparing ? "outline" : "default"} size="sm" className="w-full"
            onClick={() => onModeChange(comparing ? "detail" : "compare")}>
            {comparing ? (
              <><ArrowLeft className="h-4 w-4 mr-2" />Back to details</>
            ) : (
              <><BarChart3 className="h-4 w-4 mr-2" />Compare with another ZIP</>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ResizeHandle({
  width, onWidth, onDragging,
}: {
  width: number;
  onWidth: (px: number) => void;
  onDragging: (v: boolean) => void;
}) {
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    onDragging(true);
  };

  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    onWidth(e.clientX - left);
  };

  const up = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onDragging(false);
  };

  const key = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    const widths: Record<string, number> = {
      ArrowLeft: width - step, ArrowRight: width + step, Home: MIN_W, End: MAX_W,
    };
    if (Object.prototype.hasOwnProperty.call(widths, e.key)) {
      e.preventDefault();
      onWidth(widths[e.key]);
    }
  };

  return (
    <div role="separator" aria-orientation="vertical" aria-label="Resize panel" aria-valuenow={width}
      aria-valuemin={MIN_W} aria-valuemax={MAX_W} tabIndex={0} onPointerDown={down} onPointerMove={move}
      onPointerUp={up} onPointerCancel={up} onKeyDown={key} onDoubleClick={() => onWidth(DEFAULT_W)}
      title="Drag to resize · double-click to reset"
      className="group absolute right-0 top-0 z-30 h-full w-3 translate-x-1/2 cursor-col-resize touch-none outline-none">
      {/* A 12 px hit area surrounds the 2 px rule shown on hover or focus. */}
      <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-primary/0 transition-colors group-hover:bg-primary/40 group-focus-visible:bg-primary" />
    </div>
  );
}

function Header({
  zipData, comparing, isMobile, headingRef, onClose,
}: {
  zipData: ZipData;
  comparing: boolean;
  isMobile: boolean;
  headingRef: React.RefObject<HTMLHeadingElement>;
  onClose: () => void;
}) {
  const place = [
    zipData.city,
    zipData.state ? getStateName(zipData.state) : null,
  ].filter(Boolean).join(", ");
  const { county } = zipData;
  const metroUrl = useMetroPageUrl(zipData.metro);

  return (
    <div className="flex-none px-4 pt-3 pb-2.5 border-b border-dashboard-border bg-dashboard-panel z-10">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <h2 ref={headingRef} tabIndex={-1}
              className="text-2xl font-bold tracking-tight text-foreground outline-none tabular-nums leading-none"
            >
              {zipData.zipCode}
            </h2>
            {comparing && (
              <span className="text-xs uppercase tracking-wider font-bold text-primary">Comparing</span>
            )}
          </div>
          {/* The live region is one line; around the whole panel it read out every metric. */}
          <p className="sr-only" aria-live="polite">
            {`ZIP ${zipData.zipCode}${place ? `, ${place}` : ""}${comparing ? ", comparing" : ""}`}
          </p>
          {place && (
            <p className="mt-1 text-sm font-medium text-foreground truncate">{place}</p>
          )}
          {(county || zipData.metro) && (
            <p className="text-xs text-muted-foreground truncate">
              {county}
              {county && zipData.metro && " · "}
              {metroUrl ? (
                // Embeds sit on other sites, so the page opens beside them, not inside the frame.
                <a href={metroUrl} className="underline underline-offset-2 hover:text-foreground"
                  {...(isEmbed(window.location.search) ? { target: "_blank", rel: "noopener" } : {})}>
                  {zipData.metro}
                </a>
              ) : zipData.metro}
            </p>
          )}
        </div>
        <Button variant="ghost" size="icon"
          className={`shrink-0 text-muted-foreground hover:text-foreground ${isMobile ? "h-10 w-10" : "h-8 w-8"}`}
          onClick={onClose} aria-label="Close panel">
          <X className={isMobile ? "h-6 w-6" : "h-5 w-5"} />
        </Button>
      </div>
    </div>
  );
}

interface PanelProps {
  zipData: ZipData;
  manifest: Manifest | null;
}

function Details({ zipData, selectedMetric, manifest }: PanelProps & { selectedMetric: string }) {
  const { zipCode } = zipData;
  const hero = METRICS[selectedMetric];
  // A Redfin metric already says this in place of its number.
  const noSales = selectedMetric.startsWith("zhvi") ? noSalesNote(manifest, zipData.state) : null;

  useEffect(() => {
    void loadHistory(zipCode);
  }, [zipCode]);

  return (
    <>
      {hero && <Hero zipData={zipData} metricKey={selectedMetric} manifest={manifest} />}

      <section>
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          History
        </h3>
        <div className="rounded-lg border border-border bg-card px-3.5 py-3">
          <Suspense fallback={<div className="h-[296px] animate-pulse rounded-md bg-muted/40" aria-hidden />}>
            <Sparkline zipCode={zipCode} metric={selectedMetric}
              rangeHeld={manifest?.forecast?.backtest?.coverage?.empirical_quantiles?.["12"]} />
          </Suspense>
        </div>
      </section>

      {noSales && <p className="text-xs text-muted-foreground">{noSales}</p>}

      {METRIC_GROUPS.map((group) => (
        <MetricGroup key={group.id} group={group} zipData={zipData} manifest={manifest} highlight={selectedMetric} />
      ))}
    </>
  );
}

function Hero({ zipData, metricKey, manifest }: PanelProps & { metricKey: string }) {
  const m = METRICS[metricKey];
  const value = zipData[m.key] as number | null | undefined;
  const odd = oddValue(manifest, zipData, metricKey);
  const missing = value === null && odd === null;
  const trust = value == null ? null : certainty(zipData, metricKey);

  const period = metricKey.startsWith("zhvi")
    ? "Zillow · monthly index"
    : `Redfin · ${formatRedfinWindow(zipData.period_end)}`;

  return (
    <div className="rounded-lg border border-border bg-card px-3.5 py-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{m.label}</p>
      {missing ? (
        <p className="mt-1 text-sm font-medium text-foreground">{missingReason(manifest, zipData, metricKey)}</p>
      ) : (
        <p className="mt-0.5 text-3xl font-bold tabular-nums leading-none text-foreground">
          <MetricValue value={value} format={m.format} odd={odd} />
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <MetricChange zipData={zipData} metric={m} suffix="MoM" />
        <MetricChange zipData={zipData} metric={m} suffix="YoY" />
      </div>
      <p className="mt-2 text-xs leading-snug text-muted-foreground">
        {period}
        {trust && ` · ${trust}`}
        {value != null && uncertaintyFor(zipData, metricKey) !== null && zipData.homes_sold === undefined && (
          <>{" · "}<MetricSkeleton /></>
        )}
      </p>
      {typeof zipData.lisa === "number" && LISA_LABELS[zipData.lisa] && (
        <p className="mt-1.5 text-xs font-medium text-foreground">{LISA_LABELS[zipData.lisa]}</p>
      )}
    </div>
  );
}

function MetricGroup({ group, zipData, manifest, highlight }: PanelProps & {
  group: typeof METRIC_GROUPS[number];
  highlight: string;
}) {
  const [open, setOpen] = useState(true);

  const rows = metricRows(group.keys, manifest, zipData);

  if (rows.length === 0) return null;

  return (
    <section>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className="flex w-full items-center gap-1.5 py-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors">
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "" : "-rotate-90"}`}
          aria-hidden="true" />
        {group.label}
        <span className="ml-auto font-normal normal-case tracking-normal tabular-nums opacity-60">
          {rows.length}
        </span>
      </button>

      {open && (
        <div className="rounded-lg border border-border bg-card divide-y divide-border/60">
          <div className="flex items-baseline gap-2 px-3 py-1">
            <span className="min-w-0 flex-1" aria-hidden="true" />
            <span className="w-[88px] shrink-0 text-right text-xs font-semibold text-muted-foreground">
              vs last year
            </span>
          </div>
          {rows.map(({ metric: m, value, odd }) => (
            <div key={m.key}
              className={`flex items-baseline gap-2 px-3 py-2 ${m.key === highlight ? "bg-primary/5" : ""}`}>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={m.label}>
                {m.label}
              </span>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
                <MetricValue value={value} format={m.format} odd={odd} />
              </span>
              <span className="w-[88px] shrink-0 text-right">
                <MetricChange zipData={zipData} metric={m} suffix="YoY" compact />
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function MetricChange({ zipData, metric, suffix, compact = false }: {
  zipData: ZipData;
  metric: MetricInfo;
  suffix: "YoY" | "MoM";
  compact?: boolean;
}) {
  const key = suffix === "YoY" ? metric.yoyKey : metric.momKey;
  if (!key) return null;
  const value = zipData[key] as number | null | undefined;
  if (value === undefined) return <MetricSkeleton />;
  const change = formatChange(value, suffix === "YoY" ? metric.yoyFormat : metric.momFormat);
  if (change.isZero) return null;
  const note = suffix === "YoY" ? changeNote(zipData, metric.key) : null;
  const period = suffix === "YoY" ? "vs last year" : "vs last month";
  // An arrow beside "0.0%" names a direction the number does not show.
  const flat = parseFloat(change.formatted) === 0;
  const direction = change.isPositive ? TREND_UP_CLASS : TREND_DOWN_CLASS;
  return (
    <span
      className={`inline-flex items-center gap-1 tabular-nums ${compact ? "text-xs" : "text-xs"} ${
        flat || note !== null ? "text-muted-foreground" : direction
      }`}
      title={`${change.formatted} ${period}${note === null ? "" : `, ${note}`}`}
    >
      {!flat && <TrendTriangle up={change.isPositive} />}
      {change.formatted.replace(/^[+-]/, "")}
      {note !== null && <span className="sr-only">, {note}</span>}
      {!compact && <span className="ml-0.5 text-muted-foreground font-normal">{suffix}</span>}
    </span>
  );
}
