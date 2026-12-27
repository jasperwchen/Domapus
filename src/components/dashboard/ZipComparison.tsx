import { useState } from 'react';
import { useIsMobile } from '@/hooks/use-mobile';
import { metricRows } from "./metric-rows";
import { MetricSkeleton, MetricValue } from "./MetricSkeleton";
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Search, X, MousePointerClick } from 'lucide-react';
import { TrendTriangle } from './TrendTriangle';
import { ZipData } from './map/types';
import type { ZipTable } from '@/lib/zip-table';
import { OUTLINES } from './map/layers';
import type { Manifest } from '@/lib/manifest';
import { METRIC_GROUPS, type MetricInfo } from '@/lib/metrics';
import { gapNote, missingReason } from '@/lib/change-noise';

interface ZipComparisonProps {
  currentZip: ZipData;
  /** Dashboard-owned so map clicks can choose the comparison ZIP. */
  compareZip: ZipData | null;
  onCompareZipChange: (zip: ZipData | null) => void;
  store: ZipTable | null;
  manifest: Manifest | null;
}

export function ZipComparison({
  currentZip, compareZip, onCompareZipChange, store, manifest,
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

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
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
          <div className={`${COLUMNS} rounded-lg border border-border bg-card px-3 py-2`}>
            <ZipLabel zip={currentZip} color={OUTLINES.highlighted} />
            <ZipLabel zip={comparison} color={OUTLINES.compared} />
            <Button variant="ghost" size="icon"
              className="h-7 w-7 shrink-0 justify-self-end text-muted-foreground hover:text-foreground"
              onClick={() => onCompareZipChange(null)} aria-label="Clear comparison">
              <X className="h-4 w-4" />
            </Button>
          </div>

          {METRIC_GROUPS.map((group) => (
            <Group key={group.id} group={group} a={current} b={comparison} manifest={manifest} />
          ))}
        </>
      )}
    </div>
  );
}

/** First ZIP, second ZIP, and how the second differs. */
const COLUMNS = 'grid grid-cols-[1fr_1fr_1.2fr] items-baseline gap-x-2';

function ZipLabel({ zip, color }: { zip: ZipData; color: string }) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-sm font-semibold tabular-nums text-foreground">
        <span className="h-2.5 w-2.5 shrink-0 rounded-[2px] border-2" style={{ borderColor: color }} aria-hidden="true" />
        {zip.zipCode}
      </p>
      <p className="truncate text-xs text-muted-foreground">{zip.city}</p>
    </div>
  );
}

function Group({ group, a, b, manifest }: {
  group: typeof METRIC_GROUPS[number];
  a: ZipData;
  b: ZipData;
  manifest: Manifest | null;
}) {
  const rows = metricRows(group.keys, manifest, a, b);

  if (!rows.length) return null;

  return (
    <section>
      <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {group.label}
      </h4>
      <div className="rounded-lg border border-border bg-card divide-y divide-border/60">
        {rows.map(({ metric: m, value: av, other: bv, odd, otherOdd }) => {
          const gap = av != null && bv != null ? difference(av, bv, m) : null;
          const note = gap?.dir ? gapNote(a, b, m.key) : null;
          const lacking = av === null && odd === null ? a : bv === null && otherOdd === null ? b : null;
          return (
            <div key={m.key} className="px-3 py-2">
              <p className="text-xs text-muted-foreground">{m.label}</p>
              <div className={`${COLUMNS} mt-0.5 text-sm tabular-nums`}>
                <Value v={av} odd={odd} metric={m} higher={gap?.dir === -1} />
                <Value v={bv} odd={otherOdd} metric={m} higher={gap?.dir === 1} />
                <span title={note ?? undefined}
                  className={`text-right text-xs ${gap?.dir && !note ? 'text-foreground' : 'text-muted-foreground'}`}>
                  {av === undefined || bv === undefined ? <MetricSkeleton />
                    : gap?.text ?? (lacking && missingReason(manifest, lacking, m.key))}
                  {note && <span className="sr-only">, {note}</span>}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Value({ v, odd, metric, higher }: {
  v: number | null | undefined;
  odd: number | null;
  metric: MetricInfo;
  higher: boolean;
}) {
  return (
    <span className="flex items-center gap-1 font-semibold text-foreground">
      {v === null && odd === null ? <span className="font-normal text-muted-foreground">None</span>
        : <MetricValue value={v} format={metric.format} odd={odd} />}
      {higher && (
        <span className="text-xs text-foreground/70" aria-label="higher"><TrendTriangle up /></span>
      )}
    </span>
  );
}

const WORDS: Record<MetricInfo['format'], [up: string, down: string]> = {
  price: ['higher', 'lower'], percent: ['higher', 'lower'], number: ['more', 'fewer'],
  days: ['longer', 'shorter'], months: ['more', 'less'],
};

/**
 * The second ZIP against the first, in words. Prices and counts are a percent of the first; days, months
 * and percentages are a plain difference (20% against 30% is 10 points, not 50%). `dir` is 0 when
 * the two round to the same value.
 */
function difference(a: number, b: number, { format }: MetricInfo): { text: string; dir: -1 | 0 | 1 } | null {
  let size: number;
  let text: string;
  if (format === 'days') {
    size = Math.round(b) - Math.round(a);
    text = `${Math.abs(size).toLocaleString()} ${Math.abs(size) === 1 ? 'day' : 'days'}`;
  } else if (format === 'months' || format === 'percent') {
    size = Number((b - a).toFixed(1));
    text = `${Math.abs(size)} ${format === 'months' ? 'months' : 'points'}`;
  } else {
    if (a === 0) return b === 0 ? { text: 'The same', dir: 0 } : null;
    size = Math.round((b - a) / Math.abs(a) * 100);
    text = `${Math.abs(size)}%`;
  }
  if (size === 0) return { text: a === b ? 'The same' : 'About the same', dir: 0 };
  return { text: `${text} ${WORDS[format][size > 0 ? 0 : 1]}`, dir: size > 0 ? 1 : -1 };
}
