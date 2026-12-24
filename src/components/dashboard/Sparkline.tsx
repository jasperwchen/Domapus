// Zillow uses monthly observations; Redfin uses rolling three-month windows.
// Historical ranges exclude the forecast band.

import { useEffect, useMemo, useState } from "react";
import { forecastBand, levelsOf, loadHistory, type HistoryResult } from "@/lib/history";

const SERIES = [
  { key: "zhvi", label: "Typical value", cadence: "Zillow · monthly index", axis: "months", money: true },
  { key: "msp", label: "Sale price", cadence: "Redfin · 3-month window", axis: "periods", money: true },
  { key: "hs", label: "Homes sold", cadence: "Redfin · 3-month window", axis: "periods", money: false },
] as const;
type Series = typeof SERIES[number];
type SeriesKey = Series["key"];

const W = 340;
const H = 178;
const PAD = { l: 36, r: 10, t: 18, b: 22 };
const PLOT_W = W - PAD.l - PAD.r;
const PLOT_H = H - PAD.t - PAD.b;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const OFFERED_LEVELS = new Set(["0.5", "0.8", "0.95"]);

function fmt(v: number, money: boolean): string {
  if (!money) return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v));
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1000) return `$${Math.round(v / 1000)}k`;
  return `$${Math.round(v)}`;
}

function fmtFull(v: number, money: boolean): string {
  return money ? `$${Math.round(v).toLocaleString()}` : Math.round(v).toLocaleString();
}

function monthLabel(iso: string): string {
  const m = Number(iso.slice(5, 7));
  return `${MONTHS[m - 1] ?? "?"} ${iso.slice(0, 4)}`;
}

function monthsAfter(iso: string, h: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + h;
  return `${MONTHS[((m % 12) + 12) % 12]} ${y + Math.floor(m / 12)}`;
}

export function Sparkline({ zipCode }: { zipCode: string }) {
  const [data, setData] = useState<HistoryResult | null | undefined>();
  const [series, setSeries] = useState<SeriesKey>("zhvi");
  const [levelIdx, setLevelIdx] = useState(1); // 0.80, the nominal band

  useEffect(() => {
    let live = true;
    setData(undefined);
    loadHistory(zipCode).then((r) => {
      if (!live) return;
      setData(r);
    });
    return () => { live = false; };
  }, [zipCode]);

  if (data === undefined) return <div className="h-[190px] animate-pulse rounded-md bg-muted/40" aria-hidden />;
  if (!data) {
    return (
      <p className="text-xs text-muted-foreground">
        History is unavailable for this ZIP right now. Everything else on this panel is current.
      </p>
    );
  }
  return <Chart data={data} series={series} onSeries={setSeries} levelIdx={levelIdx} onLevel={setLevelIdx} />;
}

function Chart({
  data, series, onSeries, levelIdx, onLevel,
}: {
  data: HistoryResult;
  series: SeriesKey;
  onSeries: (s: SeriesKey) => void;
  levelIdx: number;
  onLevel: (i: number) => void;
}) {
  const { index, series: hist } = data;
  const available = SERIES.filter(s => hist[s.key]?.some(v => v != null));
  const meta = available.find(s => s.key === series) ?? available[0] ?? SERIES.find(s => s.key === series)!;
  const levels = useMemo(() => levelsOf(index).filter(l => OFFERED_LEVELS.has(l)), [index]);
  const selectedLevel = Math.min(levelIdx, levels.length - 1);
  const level = levels[selectedLevel] ?? "0.8";
  const coverage = Math.round(Number(level) * 100);
  const [cursor, setCursor] = useState<number | null>(null);

  const geom = useMemo(
    () => buildGeometry(data, meta, level),
    [data, meta, level],
  );

  // A pointer that lands on a series with no forecast must not keep an index
  // that only existed on the previous one.
  useEffect(() => { setCursor(null); }, [meta.key]);

  if (!geom) {
    return <p className="text-xs text-muted-foreground">No {meta.label.toLowerCase()} history for this ZIP.</p>;
  }

  const note = index.notes?.[meta.key];
  const hover = cursor === null ? null : geom.marks[cursor];

  // Snap by date alone so steep lines remain easy to read with mouse or touch.
  const onPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < geom.marks.length; i++) {
      const d = Math.abs(geom.marks[i].x - x);
      if (d < bestD) { bestD = d; best = i; }
    }
    setCursor(best);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {available.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => onSeries(s.key)}
            aria-pressed={s.key === meta.key}
            className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              s.key === meta.key
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:bg-muted/70"
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Reserve readout height so pointer movement does not shift the chart. */}
      <div className="flex h-8 items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] leading-tight text-muted-foreground">
            {hover ? hover.label : meta.cadence}
            {hover?.forecast && " · forecast"}
          </p>
          <p className="text-sm font-semibold leading-tight tabular-nums text-foreground">
            {fmtFull(hover?.v ?? geom.last, meta.money)}
            {!hover && <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
              {geom.lastLabel}
            </span>}
          </p>
        </div>
        {hover?.forecast && hover.lo != null && hover.hi != null && (
          <p className="shrink-0 text-right text-[11px] leading-tight tabular-nums text-muted-foreground">
            {coverage}% range
            <br />
            {fmt(hover.lo, meta.money)} to {fmt(hover.hi, meta.money)}
          </p>
        )}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none"
        role="img"
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        onPointerLeave={() => setCursor(null)}
        aria-label={`${meta.label} for this ZIP from ${geom.firstYear} to ${geom.lastYear}${
          geom.band ? `, with a ${coverage}% forecast band` : ""
        }`}
      >
        {geom.yTicks.map((t) => (
          <g key={t.v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={t.y} y2={t.y} className="stroke-border" strokeWidth={0.5}
              strokeDasharray="2 3" />
            <text x={PAD.l - 5} y={t.y + 3} textAnchor="end" className="fill-muted-foreground"
              fontSize={8.5}>
              {fmt(t.v, meta.money)}
            </text>
          </g>
        ))}

        {geom.forecastX != null && (
          <>
            <rect x={geom.forecastX} y={PAD.t} width={W - PAD.r - geom.forecastX} height={PLOT_H}
              className="fill-muted/40" />
            <VerticalLine x={geom.forecastX} className="stroke-muted-foreground/50" strokeWidth={0.75} />
            <text x={geom.forecastX + 3} y={PAD.t + 7} className="fill-muted-foreground" fontSize={8}>
              forecast →
            </text>
          </>
        )}

        {geom.band && <path d={geom.band} className="fill-primary/20" />}
        {geom.forecastLine && (
          <path d={geom.forecastLine} className="stroke-primary/70" strokeWidth={1.5}
            strokeDasharray="3 2" fill="none" />
        )}
        <path d={geom.line} className="stroke-primary" strokeWidth={1.5} strokeLinecap="round" fill="none" />

        {/* Restated series have no definition break (at is null). */}
        {geom.breakX != null && (
          <>
            <VerticalLine x={geom.breakX} className="stroke-amber-500" strokeWidth={1} strokeDasharray="2 2" />
            <title>Definition changed at {note?.at}</title>
          </>
        )}

        <line x1={PAD.l} x2={W - PAD.r} y1={PAD.t + PLOT_H} y2={PAD.t + PLOT_H} className="stroke-border"
          strokeWidth={1} />
        {geom.xTicks.map((t) => (
          <text key={t.label + t.x} x={t.x} y={H - 6} textAnchor="middle"
            className="fill-muted-foreground" fontSize={8.5}>
            {t.label}
          </text>
        ))}

        {hover && (
          <>
            <VerticalLine x={hover.x} className="stroke-foreground/40" strokeWidth={0.75} />
            <circle cx={hover.x} cy={hover.y} r={3} className="fill-primary stroke-background"
              strokeWidth={1.5} />
          </>
        )}
      </svg>

      {geom.band && levels.length > 1 && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-[10px] leading-snug text-muted-foreground">
            12-month forecast of the Zillow index, not of the sale price. The band is
            calibrated to the selected target coverage; measured coverage can differ.
          </p>
          <label className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
            <span className="sr-only">Forecast confidence level</span>
            <select value={selectedLevel}
              onChange={(e) => onLevel(Number(e.target.value))}
              className="rounded border border-border bg-card px-1 py-0.5 text-[10px] tabular-nums">
              {levels.map((l, i) => (
                <option key={l} value={i}>{Math.round(Number(l) * 100)}% band</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {note?.note && (
        <p className="text-[10px] leading-snug text-amber-700 dark:text-amber-500">{note.note}</p>
      )}
    </div>
  );
}

function VerticalLine({ x, ...props }: {
  x: number; className: string; strokeWidth: number; strokeDasharray?: string;
}) {
  return <line x1={x} x2={x} y1={PAD.t} y2={PAD.t + PLOT_H} {...props} />;
}

interface Mark {
  x: number;
  y: number;
  v: number;
  label: string;
  forecast: boolean;
  lo?: number;
  hi?: number;
}

function buildGeometry({ index, series: hist }: HistoryResult, meta: Series, level: string) {
  const series = meta.key;
  const values = hist[series];
  const axis = meta.axis === "months" ? index.zhvi_months : index.periods;
  if (!values || values.length !== axis.length) return null;

  const present = values
    .map((v, i) => [i, v] as const)
    .filter((p): p is readonly [number, number] => p[1] != null);
  if (present.length < 2) return null;

  const bands = series === "zhvi" ? index.horizons.flatMap((h, k) => {
    const band = forecastBand(index, hist, k, level);
    return band ? [{ h, ...band }] : [];
  }) : [];

  const [lastObsIdx, last] = present[present.length - 1];
  const xMax = lastObsIdx + (bands[bands.length - 1]?.h ?? 0);
  const xMin = present[0][0];

  let min = Infinity;
  let max = -Infinity;
  for (const [, v] of present) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  for (const { lo, hi } of bands) {
    if (lo < min) min = lo;
    if (hi > max) max = hi;
  }
  if (!(max > min)) max = min + 1;

  const sx = (i: number) => PAD.l + ((i - xMin) / Math.max(xMax - xMin, 1)) * PLOT_W;
  const sy = (v: number) => PAD.t + (1 - (v - min) / (max - min)) * PLOT_H;

  const pointAt = (i: number, v: number) => `${sx(i).toFixed(1)},${sy(v).toFixed(1)}`;
  // A missing period breaks the line: joining across it drew months that have no data.
  // A point with no neighbour on either side is a zero-length segment, a dot under round caps.
  const line = present
    .map(([i, v], k) => {
      const pt = pointAt(i, v);
      if (k > 0 && present[k - 1][0] === i - 1) return `L${pt}`;
      const alone = k === present.length - 1 || present[k + 1][0] !== i + 1;
      return `M${pt}${alone ? "h0" : ""}`;
    })
    .join("");

  let forecastLine: string | null = null;
  let band: string | null = null;
  if (bands.length) {
    const origin = `M${pointAt(lastObsIdx, last)}`;
    const path = (items: typeof bands, key: "point" | "lo" | "hi") =>
      items.map(b => `L${pointAt(lastObsIdx + b.h, b[key])}`).join("");
    forecastLine = origin + path(bands, "point");
    band = origin + path(bands, "hi") + path([...bands].reverse(), "lo") + "Z";
  }

  const lastAxis = axis[Math.min(lastObsIdx, axis.length - 1)];
  const marks: Mark[] = [
    ...present.map(([i, v]) => ({ x: sx(i), y: sy(v), v, label: monthLabel(axis[i]), forecast: false })),
    ...bands.map(b => ({
      x: sx(lastObsIdx + b.h), y: sy(b.point), v: b.point, label: monthsAfter(lastAxis, b.h),
      forecast: true, lo: b.lo, hi: b.hi,
    })),
  ];
  const yTicks = [min, (min + max) / 2, max].map((v) => ({ v, y: sy(v) }));

  // Year ticks use real axis entries within the series.
  const span = lastObsIdx - xMin;
  const wanted = Math.min(4, Math.max(2, Math.floor(span / 12)));
  const xTicks = Array.from({ length: wanted }, (_, k) => {
    const i = Math.round(xMin + (span * k) / (wanted - 1));
    return { x: sx(i), label: axis[i].slice(0, 4) };
  });

  const at = index.notes?.[series]?.at ?? null;
  const breakIdx = at ? axis.indexOf(at) : -1;

  return {
    line,
    forecastLine,
    band,
    breakX: breakIdx >= 0 ? sx(breakIdx) : null,
    forecastX: bands.length ? sx(lastObsIdx) : null,
    marks,
    yTicks,
    xTicks,
    last,
    lastLabel: monthLabel(lastAxis),
    firstYear: axis[xMin].slice(0, 4),
    lastYear: lastAxis.slice(0, 4),
  };
}
