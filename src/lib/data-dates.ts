import { cachedRequest, fetchData } from "./data-url";

// last_updated.json, fetched once. Show `period_end` / `zhvi_period_end` (data freshness),
// never `last_updated_utc` (when the cron ran).

export interface DataDates {
  last_updated_utc: string | null;
  period_end: string | null;
  zhvi_period_end: string | null;
}

const EMPTY: DataDates = { last_updated_utc: null, period_end: null, zhvi_period_end: null };

const cached = new Map<string, Promise<DataDates>>();

export function fetchDataDates(): Promise<DataDates> {
  return cachedRequest(cached, "last_updated.json", () =>
    fetchData("last_updated.json", response => response.json()).then(json => ({
      last_updated_utc: json.last_updated_utc ?? null,
      period_end: json.period_end ?? null,
      zhvi_period_end: json.zhvi_period_end ?? null,
    })),
  );
}

function parsePeriod(period: string | null | undefined): Date | null {
  if (!period) return null;
  const parsed = new Date(`${period}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDate(period: string | null | undefined, options: Intl.DateTimeFormatOptions): string {
  return parsePeriod(period)?.toLocaleDateString("en-US", options) ?? "N/A";
}

// ZHVI uses calendar months. Redfin uses the actual end of its three-month window (89-92 days).
export function formatPeriod(period: string | null | undefined): string {
  return formatDate(period, { month: "long", year: "numeric" });
}

export function formatPeriodDay(period: string | null | undefined): string {
  return formatDate(period, { year: "numeric", month: "long", day: "numeric" });
}

export function formatRedfinWindow(period: string | null | undefined): string {
  const day = formatDate(period, { year: "numeric", month: "short", day: "numeric" });
  return day === "N/A" ? day : `3 months ending ${day}`;
}

const DAY_MS = 86_400_000;
// `serialize.STALE_WARN_DAYS`: the pipeline publishes past this and promises this banner.
const STALE_AT_BUILD_DAYS = 45;
// A healthy period is ~20 days old on release day and ~50 just before the next one, so past
// 65 at view time a monthly release has been missed.
const STALE_AT_VIEW_DAYS = 65;

/** The older of the two periods when the data is staler than a healthy monthly cycle, else null. */
export function stalePeriod(dates: DataDates, now: Date = new Date()): string | null {
  const built = dates.last_updated_utc ? new Date(dates.last_updated_utc) : null;
  let oldest: string | null = null;
  for (const period of [dates.period_end, dates.zhvi_period_end]) {
    const end = parsePeriod(period);
    if (!end) continue;
    const viewAge = (now.getTime() - end.getTime()) / DAY_MS;
    const buildAge = built ? (built.getTime() - end.getTime()) / DAY_MS : 0;
    if ((viewAge > STALE_AT_VIEW_DAYS || buildAge > STALE_AT_BUILD_DAYS)
        && (!oldest || period! < oldest)) {
      oldest = period;
    }
  }
  return oldest;
}

export { EMPTY as EMPTY_DATA_DATES };
