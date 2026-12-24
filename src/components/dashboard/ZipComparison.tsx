import { useState } from 'react';
import { useIsMobile } from '@/hooks/use-mobile';
import { metricRows } from "./metric-rows";
import { MetricSkeleton, MetricValue } from "./MetricSkeleton";
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Search, X, MousePointerClick } from 'lucide-react';
import { TrendTriangle, TREND_UP_CLASS, TREND_DOWN_CLASS } from './TrendTriangle';
import { ZipData } from './map/types';
import type { ZipTable } from '@/lib/zip-table';
import { FormatType } from './map/utils';
import { METRIC_GROUPS } from '@/lib/metrics';
import { differenceNoise, noiseNote } from '@/lib/change-noise';

interface ZipComparisonProps {
  currentZip: ZipData;
  /** Dashboard-owned so map clicks can choose the comparison ZIP. */
  compareZip: ZipData | null;
  onCompareZipChange: (zip: ZipData | null) => void;
  store: ZipTable | null;
}

export function ZipComparison({
  currentZip, compareZip, onCompareZipChange, store,
}: ZipComparisonProps) {
  const isMobile = useIsMobile();
  const [searchZip, setSearchZip] = useState('');
  const [error, setError] = useState('');

  const current = store?.get(currentZip.zipCode) ?? currentZip;
  const comparison = compareZip && (store?.get(compareZip.zipCode) ?? compareZip);

  const handleSearch = () => {
    const q = searchZip.trim();
    if (!q) return;
    if (q === currentZip.zipCode) {
      setError('That is the ZIP you are comparing from.');
      return;
    }
    const found = store?.get(q) ?? null;
    if (!found) {
      setError('No ZIP code by that number in this release.');
      return;
    }
    setError('');
    onCompareZipChange(found);
    setSearchZip('');
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Input type="text" pattern="[0-9]*" inputMode="numeric" maxLength={5} placeholder="ZIP code"
          value={searchZip} onChange={(e) => setSearchZip(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => { if (e.key === 'Enter') handleSearch(); }} aria-label="ZIP code to compare"
          className="h-9" />
        <Button onClick={handleSearch} size="sm" className="h-9 px-3" aria-label="Search">
          <Search className="h-4 w-4" />
        </Button>
      </div>

      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <MousePointerClick className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Or {isMobile ? 'tap' : 'click'} any ZIP on the map.
      </p>

      {error && <p className="text-xs text-rose-600">{error}</p>}

      {!comparison ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">
            Comparing from {currentZip.zipCode}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Pick a second ZIP to see the two side by side.</p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
            <ZipLabel zip={currentZip} />
            <span className="text-[11px] font-medium text-muted-foreground">vs</span>
            <ZipLabel zip={comparison} right />
            <Button variant="ghost" size="icon"
              className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => onCompareZipChange(null)} aria-label="Clear comparison">
              <X className="h-4 w-4" />
            </Button>
          </div>

          {METRIC_GROUPS.map((group) => (
            <Group key={group.id} group={group} a={current} b={comparison} />
          ))}
        </>
      )}
    </div>
  );
}

function ZipLabel({ zip, right = false }: { zip: ZipData; right?: boolean }) {
  return (
    <div className={right ? "flex-1 min-w-0 text-right" : "flex-1 min-w-0"}>
      <p className="text-sm font-semibold tabular-nums text-foreground">{zip.zipCode}</p>
      <p className="truncate text-[11px] text-muted-foreground">{zip.city || 'n/a'}</p>
    </div>
  );
}

/** Color and arrows show direction, not whether a difference is better. */
function Group({ group, a, b }: {
  group: typeof METRIC_GROUPS[number];
  a: ZipData;
  b: ZipData;
}) {
  const rows = metricRows(group.keys, a, b);

  if (!rows.length) return null;

  return (
    <section>
      <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {group.label}
      </h4>
      <div className="rounded-lg border border-border bg-card divide-y divide-border/60">
        {rows.map(({ metric: m, value: av, other: bv }) => {
          const rel = relative(av ?? null, bv ?? null, m.format);
          const noise = rel.dir !== 0 ? differenceNoise(a, b, m.key) : null;
          const direction = rel.dir > 0 ? TREND_UP_CLASS : TREND_DOWN_CLASS;
          return (
            <div key={m.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3 py-2">
              <span className="w-full min-w-0 text-xs text-muted-foreground md:w-auto md:flex-1">
                {m.label}
              </span>
              <Value v={av} format={m.format} higher={rel.dir < 0} />
              <Value v={bv} format={m.format} higher={rel.dir > 0} />
              <span
                className={`inline-flex w-[52px] shrink-0 items-center justify-end gap-1 text-[11px] tabular-nums ${
                  noise !== null || rel.dir === 0 ? 'text-muted-foreground' : direction
                }`}
                title={noise !== null ? noiseNote(noise) : undefined}
              >
                {rel.dir !== 0 && <TrendTriangle up={rel.dir > 0} />}
                {av === undefined || bv === undefined ? <MetricSkeleton /> : rel.text}
                {noise !== null && <span className="sr-only">, {noiseNote(noise)}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Keep value columns aligned when only one has an arrow. */
function Value({ v, format, higher }: {
  v: number | null | undefined;
  format: FormatType;
  higher: boolean;
}) {
  return (
    <span className="flex w-[66px] shrink-0 items-baseline justify-end">
      {higher && (
        <span className="mr-1 self-center text-xs text-foreground/70" aria-label="higher">
          <TrendTriangle up />
        </span>
      )}
      <span className="text-xs font-semibold tabular-nums text-foreground">
        <MetricValue value={v} format={format} />
      </span>
    </span>
  );
}

/** B vs A as a percent of A, or in points for metrics that are already percentages (20% vs
 *  30% is +10 pts, not +50%). `dir` is 0 when undefined or when both round to the same value. */
function relative(
  a: number | null, b: number | null, format: FormatType,
): { text: string; dir: -1 | 0 | 1 } {
  if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b)) {
    return { text: 'n/a', dir: 0 };
  }
  if (format === 'percent') {
    const pts = b - a;
    // One decimal under 10: sale-to-list ratios sit near 100 and differ by a point or two.
    const text = Math.abs(pts) < 10 ? pts.toFixed(1) : pts.toFixed(0);
    if (Number(text) === 0) return { text: '±0 pts', dir: 0 };
    return { text: `${text.replace('-', '')} pts`, dir: pts > 0 ? 1 : -1 };
  }
  if (a === 0) return { text: 'n/a', dir: 0 };
  const pct = (b - a) / Math.abs(a) * 100;
  if (Math.abs(pct) < 0.5) return { text: '±0%', dir: 0 };
  return { text: `${Math.abs(pct).toFixed(0)}%`, dir: pct > 0 ? 1 : -1 };
}
