import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Calendar, BookOpen, List, Map as MapIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MetricSelector, MetricType } from "./MetricSelector";
import { SearchBox } from "./SearchBox";
import { useIsMobile } from "@/hooks/use-mobile";
import { trackError } from "@/lib/analytics";
import { useMapPresence } from "@/lib/map-presence";
import type { Place } from "@/lib/places";
import type { ZipTable } from "@/lib/zip-table";
import { fetchDataDates, formatPeriod, formatPeriodDay, formatRedfinWindow, stalePeriod, EMPTY_DATA_DATES, type DataDates } from "@/lib/data-dates";

const GithubIcon = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
  </svg>
);
const BASE_PATH = import.meta.env.BASE_URL;

/** Narrowest the search box gets before a link label gives up its text. */
const SEARCH_FLOOR = 180;
/** Label sets in the order they give way: all, then GitHub icon only, then icons only. */
const LABEL_STEPS = ["all", "some", "none"] as const;

// Fit labels in one synchronous pass to avoid painting intermediate layouts.
function fitLabels(header: HTMLElement, actions: HTMLElement) {
  const search = header.querySelector<HTMLElement>("[data-top-bar-search]");
  for (const step of LABEL_STEPS) {
    header.dataset.labels = step;
    // Right-aligned actions overflow left, outside scrollWidth.
    const first = actions.firstElementChild?.getBoundingClientRect().left ?? Infinity;
    const fits = first >= actions.getBoundingClientRect().left - 0.5
      && (!search || search.offsetWidth >= SEARCH_FLOOR);
    if (fits) return;
  }
}

/**
 * The header every page shares. The static landing pages copy its markup in
 * scripts/build-pages.mjs (`topBar`); change the two together.
 */
export function TopBarShell({
  center, actions, page = "map", onMap,
}: {
  center?: React.ReactNode;
  actions?: React.ReactNode;
  page?: "map" | "methodology" | "export";
  onMap?: () => void;
}) {
  // Carry the query string so returning from methodology restores the map view.
  const { search } = useLocation();
  const { alive } = useMapPresence();
  // Methodology has its own heading, and a page takes one.
  const Wordmark = page === "methodology" ? "p" : "h1";
  const headerRef = useRef<HTMLElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const header = headerRef.current, actions = actionsRef.current;
    if (!header || !actions) return;
    fitLabels(header, actions);
    // jsdom has no ResizeObserver.
    if (typeof ResizeObserver === "undefined") return;
    // Refit a frame later to avoid ResizeObserver loop errors from label changes.
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitLabels(header, actions));
    });
    ro.observe(header);
    const search = header.querySelector("[data-top-bar-search]");
    if (search) ro.observe(search);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); };
  }, []);

  return (
    <header ref={headerRef} data-top-bar
      className="group/bar flex items-center justify-between gap-3 px-3 sm:px-5 py-2 bg-dashboard-panel border-b border-dashboard-border h-14 sm:h-16">
      <div className="flex items-center gap-3 lg:gap-5 min-w-0">
        {/* No query string: the logo is the reset, a full reload into the default view. */}
        <a href={BASE_PATH}
          className="flex items-center gap-2 hover:opacity-80 transition-opacity min-w-0"
          title="Reset the map">
          <img src={`${BASE_PATH}Logo.svg`} alt="Domapus Logo" width="40" height="40"
            className="w-8 h-8 sm:w-9 sm:h-9 flex-shrink-0" />
          <div className="flex flex-col font-logo min-w-0">
            <Wordmark className="text-base font-bold text-dashboard-text-primary leading-tight truncate">
              Domapus
            </Wordmark>
            <p className="text-xs text-dashboard-text-secondary leading-tight truncate hidden sm:block">
              {/* Never change this text, on any page. */}
              Housing Market Analysis
            </p>
          </div>
        </a>
        {center}
      </div>

      <div ref={actionsRef} className="flex items-center justify-end flex-1 min-w-0 gap-2 sm:gap-3">
        {actions}

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {page !== "map" && (onMap ? (
            <Button variant="outline" size="sm" onClick={onMap} title="Map">
              <MapIcon className="h-4 w-4" />
              <span className={LABEL_LAST}>Map</span>
            </Button>
          ) : (
            // A full load starts boot fetches when the map has never mounted.
            <IconLink {...(alive ? { to: `/${search}` } : { href: `${BASE_PATH}${search}` })} label="Map">
              <MapIcon className="h-4 w-4" />
            </IconLink>
          ))}
          {page !== "methodology" && (
            <IconLink to={`/methodology/${search}`} label="Methodology">
              <BookOpen className="h-4 w-4" />
            </IconLink>
          )}
          {/* A static page, so a full load like the Map link. */}
          <IconLink href={`${BASE_PATH}places/`} label="Places">
            <List className="h-4 w-4" />
          </IconLink>
          <IconLink href="https://github.com/jasperwchen/Domapus" label="GitHub" external first>
            <GithubIcon className="h-4 w-4" />
          </IconLink>
          {/* Temp ignore, DO NOT change/remove  
          <IconLink
            href="https://buymeacoffee.com/JasperC"
            label="Sponsor"
            external
            className="bg-pink-600 hover:bg-pink-700 text-white"
          >
            <Heart className="h-4 w-4" />
          </IconLink> 
          */}
        </div>
      </div>
    </header>
  );
}

// Phones always get icons only. Full strings so Tailwind generates them.
const LABEL_FIRST = "hidden md:group-data-[labels=all]/bar:inline";
const LABEL_LAST = "hidden md:group-data-[labels=all]/bar:inline md:group-data-[labels=some]/bar:inline";

// Full-load hrefs keep the canonical trailing slash; external links announce the new tab.
type IconLinkProps = {
  label: string;
  className?: string;
  external?: boolean;
  first?: boolean;
  children: React.ReactNode;
} & ({ to: string; href?: never } | { href: string; to?: never });

function IconLink({ label, className, external = false, first = false, children, ...dest }: IconLinkProps) {
  const inner = (
    <>
      {children}
      <span className={first ? LABEL_FIRST : LABEL_LAST}>{label}</span>
    </>
  );
  const externalProps = external ? {
    "aria-label": `${label} (opens in a new tab)`, target: "_blank", rel: "noopener noreferrer",
  } : {};
  return (
    <Button variant="outline" size="sm" asChild className={className}>
      {dest.to !== undefined
        ? <Link to={dest.to} title={label}>{inner}</Link>
        : <a href={dest.href} title={label} {...externalProps}>{inner}</a>}
    </Button>
  );
}

interface TopBarProps {
  dates?: DataDates;
  selectedMetric: MetricType;
  onMetricChange: (metric: MetricType) => void;
  onMetricMenuOpen?: () => void;
  onSearch: (zipCode: string, trigger: number) => void;
  onSearchSubmit?: () => void;
  store: ZipTable | null;
  onPlaceSearch?: (place: Place | null) => void;
  hideMobileControls?: boolean;
  children?: React.ReactNode; // Optional buttons like <MapExport />
}

export function TopBar({
  selectedMetric, onMetricChange, onMetricMenuOpen, onSearch, onSearchSubmit,
  store, onPlaceSearch, hideMobileControls = false, children, dates,
}: TopBarProps) {
  const isMobile = useIsMobile();
  const [fetchedDates, setDataDates] = useState<DataDates>(EMPTY_DATA_DATES);
  const dataDates = dates ?? fetchedDates;

  useEffect(() => {
    if (dates) return;
    let isMounted = true;
    fetchDataDates()
      .then((dates) => { if (isMounted) setDataDates(dates); })
      .catch((err: unknown) => {
        console.error("Error fetching last_updated.json:", err);
        trackError("last_updated_fetch_failed", err instanceof Error ? err.message : "Failed to fetch last updated");
      });
    return () => { isMounted = false; };
  }, [dates]);

  const isZillowMetric = selectedMetric.startsWith("zhvi");
  const activePeriod = isZillowMetric
    ? dataDates.zhvi_period_end ?? dataDates.period_end
    : dataDates.period_end;
  const sourceLabel = isZillowMetric ? "Zillow" : "Redfin";
  // DO NOT CHANGE LABEL
  const periodLabel = "Data through:";
  const periodValue = isZillowMetric ? formatPeriod(activePeriod) : formatPeriodDay(activePeriod);
  const periodPhrase = isZillowMetric
    ? `through ${formatPeriod(activePeriod)}`
    : formatRedfinWindow(activePeriod);
  const stale = stalePeriod(dataDates);
  const runDate = dataDates.last_updated_utc
    ? new Date(dataDates.last_updated_utc).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
    : "unknown";

  const metricSelector = (
    <MetricSelector selectedMetric={selectedMetric} onMetricChange={onMetricChange}
      onOpen={onMetricMenuOpen} />
  );
  const searchBox = (
    <SearchBox onSearch={onSearch} onSearchSubmit={onSearchSubmit} store={store}
      onPlaceSearch={onPlaceSearch} dropUp={isMobile} />
  );
  return (
    <>
      <TopBarShell
        center={!isMobile ? metricSelector : undefined}
        actions={
          <>
            {!isMobile && (
              // 296px shows a typical place name beside the Search button.
              <div data-top-bar-search className="w-full max-w-[296px] min-w-[104px] flex-shrink">
                {searchBox}
              </div>
            )}
            {!isMobile && (
              <div
                className="items-center text-dashboard-text-secondary gap-2 flex-shrink-0 hidden xl:flex"
                title={`${sourceLabel} data, ${periodPhrase}. Site last refreshed ${runDate}.`}>
                <Calendar className="h-4 w-4 opacity-80" />
                <div className="flex flex-col">
                  <span className="text-xs font-medium whitespace-nowrap">{periodLabel}</span>
                  <span className="text-xs font-medium whitespace-nowrap">{periodValue}</span>
                </div>
              </div>
            )}
            {children}
          </>
        }
      />

      {stale && (
        <div role="status" className="px-3 sm:px-5 py-1.5 text-xs text-center bg-amber-50 text-amber-900 border-b border-amber-200">
          This data is older than usual: the latest figures cover the period ending {formatPeriodDay(stale)}.
          A newer monthly update has not been published yet.
        </div>
      )}

      {isMobile && (
        <div data-mobile-controls hidden={hideMobileControls}
          className="fixed left-4 right-4 z-[1001] bg-dashboard-panel border border-dashboard-border rounded-lg p-3 shadow-lg"
          style={{ bottom: 'calc(1rem + env(safe-area-inset-bottom))' }}>
          <div className="space-y-2.5">
            {metricSelector}
            {searchBox}
          </div>
        </div>
      )}
    </>
  );
}
