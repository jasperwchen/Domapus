import { useState, useCallback, useEffect, useMemo, useRef, useReducer } from "react";
import type * as maplibregl from "maplibre-gl";
import { useSnapshotPacks } from "@/hooks/useSnapshotPacks";
import { ZipData } from "./map/types";
import { MapExport } from "@/components/MapExport";
import { PaintTableSource, ViewportClassSource, visibleZipRows, type ClassSource } from "@/lib/class-source";
import { CHOROPLETH_COLORS } from "@/lib/choropleth";
import { boot, bootManifest, fetchManifest, fetchPaint, prefetchPaints, outlierCount, type Manifest } from "@/lib/manifest";
import { PaintTable } from "@/lib/paint-table";
import { useLatest } from "@/hooks/use-latest";
import { useIsMobile } from "@/hooks/use-mobile";
import { toast } from "@/hooks/use-toast";
import { TopBar } from "./TopBar";
import { MapLibreMap, type MetroHighlight } from "./MapLibreMap";
import { Legend } from "./Legend";
import { Sidebar } from "./Sidebar";
import { MetricType } from "./MetricSelector";
import { useUrlState, parseView } from "@/hooks/useUrlState";
import { formatPeriod, formatRedfinWindow } from "@/lib/data-dates";
import { PAINTED_METRICS } from "@/lib/metrics";
import { MobileBottomSheet } from "./MobileBottomSheet";
import { beginMetricSwitch } from "@/lib/perf";
import { metroBounds } from "@/lib/metros";
import type { Place } from "@/lib/places";
import type { ZipTable } from "@/lib/zip-table";
import { track, trackOnce } from "@/lib/analytics";
import { EmbedCredit } from "./Embed";
import { isEmbed } from "@/lib/embed";
import { useMapPresence } from "@/lib/map-presence";

function readUrlParams(search: string) {
  const params = new URLSearchParams(search);
  const rawMetric = params.get("metric");
  const validMetric = rawMetric !== null && Object.prototype.hasOwnProperty.call(PAINTED_METRICS, rawMetric);
  return {
    zip: params.get("zip") || undefined,
    compare: params.get("compare") || undefined,
    // A metric outside the painted registry must not label the fallback paint table.
    metric: validMetric ? rawMetric as MetricType : undefined,
    invalidMetric: rawMetric !== null && !validMetric,
    ...parseView(params),
  };
}

interface PanelState {
  selectedZip: ZipData | null;
  sheetZip: ZipData | null;
  mode: "detail" | "compare";
  compareZip: ZipData | null;
  searchZip: string;
  searchTrigger: number;
  sidebarOpen: boolean;
}

const closedPanel = { selectedZip: null, sheetZip: null, sidebarOpen: false };
const detailMode = { mode: "detail" as const, compareZip: null };
const initialPanel: PanelState = { ...closedPanel, ...detailMode, searchZip: "", searchTrigger: 0 };

type PanelUpdate = Partial<PanelState> & { flyTo?: boolean; keepSheet?: boolean };
function panelReducer(state: PanelState, { flyTo, keepSheet, ...updates }: PanelUpdate): PanelState {
  if (flyTo) updates.searchTrigger = state.searchTrigger + 1;
  if (keepSheet) updates.sheetZip = state.sheetZip;
  // A closed sheet's initial exit callback must not cause another render.
  if (Object.keys(updates).every(key => {
    const field = key as keyof PanelState;
    return state[field] === updates[field];
  })) return state;
  return { ...state, ...updates };
}

/** A ZIP from the address. The table reads "1e4" as a number, so check the text first. */
const lookUp = (core: ZipTable, zip?: string) => zip && /^\d{1,5}$/.test(zip) ? core.get(zip) : null;

function trackSelection(zip: ZipData, method: "map" | "search" | "link") {
  track("zip_select", { state: zip.state ?? undefined, metro: zip.metro ?? undefined, method });
}

function selectedPanel(zip: ZipData): PanelUpdate {
  return { selectedZip: zip, sheetZip: zip, sidebarOpen: true };
}

export function HousingDashboard() {
  const isMobile = useIsMobile();
  const { visible } = useMapPresence();
  const { setUrlState, navigation } = useUrlState();
  const [initialUrlState] = useState(() => readUrlParams(navigation.search));
  const [embed] = useState(() => isEmbed(navigation.search));
  const navigationState = useMemo(() => readUrlParams(navigation.search), [navigation]);
  const initialNavigation = useRef(navigation);
  const navigationView = useMemo(() => navigation === initialNavigation.current
    ? undefined : parseView(new URLSearchParams(navigation.search)), [navigation]);

  const initialMetric = initialUrlState.metric ?? "zhvi";
  const [selectedMetric, setSelectedMetric] = useState(initialMetric);
  const [panel, updatePanel] = useReducer(panelReducer, initialPanel);
  const { selectedZip, sheetZip, mode, compareZip, searchZip, searchTrigger, sidebarOpen } = panel;
  const setCompareZip = useCallback((zip: ZipData | null) => {
    updatePanel({ compareZip: zip });
    setUrlState({ compare: zip?.zipCode });
  }, [setUrlState]);
  const [isExportMode, setIsExportMode] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detailsStarted, setDetailsStarted] = useState(false);
  const [detailsAttempt, setDetailsAttempt] = useState(0);
  const [autoScale, setAutoScale] = useState(false);
  const [showLisa, setShowLisa] = useState(false);
  const [metroHighlight, setMetroHighlight] = useState<MetroHighlight | null>(null);

  // Painting must begin independently of the snapshot packs.
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [paint, setPaint] = useState<PaintTable | null>(null);
  const [visibleRows, setVisibleRows] = useState<Int32Array | null>(null);

  const lastMove = useRef<{
    bounds: maplibregl.LngLatBounds;
    loaded: () => readonly string[];
  } | null>(null);
  const initialLoadRef = useRef(false);
  const hasUserInteractedRef = useRef(false);

  const startDetails = useCallback(() => setDetailsStarted(true), []);
  const { store, core, complete, detailsError, isLoading, progress } =
    useSnapshotPacks(manifest, selectedMetric, visible, detailsStarted, detailsAttempt);

  useEffect(() => {
    if (!visible || detailsStarted) return;
    if (new URLSearchParams(navigation.search).has("zip")) {
      startDetails();
      return;
    }
    const timer = setTimeout(startDetails, Math.max(0, 15_000 - performance.now()));
    return () => clearTimeout(timer);
  }, [visible, detailsStarted, navigation.search, startDetails]);

  useEffect(() => {
    if (embed) {
      let host: string | undefined;
      try { host = document.referrer ? new URL(document.referrer).hostname : undefined; } catch { /* opaque referrer */ }
      trackOnce("embed_view", { metric: initialUrlState.metric ?? "zhvi", embed_host: host });
      return;
    }
    const { zip, metric, lat, zoom, bounds } = initialUrlState;
    const hasView = lat !== undefined || zoom !== undefined || bounds !== undefined;
    if (zip || metric || hasView) {
      trackOnce("deep_link_open", { metric: metric ?? "zhvi", has_zip: !!zip, has_view: hasView });
    }
  }, [embed, initialUrlState]);

  // Only external navigation restores state; our own pan writes must not move the camera.
  useEffect(() => {
    initialLoadRef.current = false;
    hasUserInteractedRef.current = false;
    setSelectedMetric(navigationState.metric ?? "zhvi");
    updatePanel(detailMode);
    if (navigationState.invalidMetric) setUrlState({ metric: "zhvi" });
  }, [navigationState, setUrlState]);

  const installed = useRef<{ manifest: Manifest; metric: MetricType } | null>(null);

  useEffect(() => {
    let alive = true;

    const build = (buf: ArrayBuffer, mf: Manifest) =>
      PaintTable.from(buf, selectedMetric, mf.classes, CHOROPLETH_COLORS.length);

    (async () => {
      let mf: Manifest;
      let table: PaintTable;
      try {
        try {
          // index.html started both fetches in one tick before the bundle parsed.
          const booting = installed.current ? null : boot();
          mf = installed.current?.manifest ??
            (await (bootManifest() ?? booting?.then(result => result?.manifest))) ?? (await fetchManifest());
          if (alive && !installed.current) setManifest(mf);
          const booted = selectedMetric === initialMetric ? await booting : null;
          const buf =
            booted && booted.metric === selectedMetric
              ? booted.paint
              : await fetchPaint(mf, selectedMetric);
          table = build(buf, mf);
        } catch (stale) {
          // A cached manifest can name paint files deleted by a new release.
          console.warn("[HousingDashboard] paint table failed, refetching the manifest:", stale);
          mf = await fetchManifest(true);
          table = build(await fetchPaint(mf, selectedMetric), mf);
        }
      } catch (err) {
        console.error("[HousingDashboard] paint table failed:", err);
        if (!alive) return;
        const previous = installed.current?.metric;
        if (previous && previous !== selectedMetric) {
          // Roll back the label with the paint table.
          toast({
            title: `Could not load ${PAINTED_METRICS[selectedMetric]?.label ?? selectedMetric}`,
            description: "The map is back on the previous metric. Try again in a moment.",
          });
          setSelectedMetric(previous);
          setUrlState({ metric: previous });
          return;
        }
        setLoadError(
          err instanceof Error && err.message
            ? err.message
            : "Could not load the map colours. Check your connection and try again.",
        );
        return;
      }
      if (!alive) return;
      installed.current = { manifest: mf, metric: selectedMetric };
      setManifest(current => current &&
        current.release_id === mf.release_id && current.generated_utc === mf.generated_utc ? current : mf);
      setPaint(table);
    })();

    return () => { alive = false; };
  }, [initialMetric, selectedMetric, setUrlState]);

  const release = manifest?.release_id ?? manifest?.generated_utc;
  useEffect(() => {
    initialLoadRef.current = false;
    updatePanel({ ...closedPanel, compareZip: null });
    setMetroHighlight(null);
  }, [release]);

  // In compare mode the URL and outline still name the primary ZIP.
  const handleZipSelect = useCallback((zip: ZipData, method: "map" | "search" = "map") => {
    initialLoadRef.current = true;
    hasUserInteractedRef.current = true;
    const changed = zip.zipCode !== selectedZip?.zipCode;
    const comparing = mode === "compare" && changed;
    const choice = comparing ? { sidebarOpen: true, compareZip: zip } : selectedPanel(zip);
    const search = method === "search" ? { searchZip: zip.zipCode, flyTo: true } : {};
    if (!comparing && changed) trackSelection(zip, method);
    updatePanel({ ...choice, ...search });
    setUrlState(comparing ? { compare: zip.zipCode } : { zip: zip.zipCode, metric: selectedMetric });
  }, [mode, selectedZip, selectedMetric, setUrlState]);

  // A fresh object per pick, so picking the same place again refits the camera.
  const handlePlaceSearch = useCallback((place: Place | null) => {
    if (!place || !core) {
      setMetroHighlight(null);
      return;
    }
    const { kind, name, zips } = place;
    hasUserInteractedRef.current = true;
    track("search", { search_type: kind, search_term: name, found: true });
    setMetroHighlight({ name, zips, bounds: metroBounds(core, zips) });
  }, [core]);

  const handleSearch = useCallback((zip: string) => {
    hasUserInteractedRef.current = true;

    const row = core?.get(zip);
    track("search", { search_type: "zip", found: !!row });
    if (row) {
      handleZipSelect(row, "search");
      return;
    }

    toast({
      title: `No data for ZIP ${zip}`,
      description:
        "Check the code, or try a nearby one. Not every ZIP code has a housing market either source reports on.",
    });
  }, [core, handleZipSelect]);

  // Clear outline and URL now, keeping sheet contents until its close animation ends.
  const handleSidebarClose = useCallback(() => {
    initialLoadRef.current = true;
    updatePanel({ ...closedPanel, ...detailMode, searchZip: "", keepSheet: isMobile });
    setUrlState({ zip: undefined, compare: undefined });
  }, [setUrlState, isMobile]);

  const handleSheetExited = useCallback(() => {
    updatePanel({ sheetZip: null });
  }, []);

  const handleModeChange = useCallback((next: "detail" | "compare") => {
    updatePanel(next === "detail" ? detailMode : { mode: next });
    if (next === "compare") track("compare_open");
    else setUrlState({ compare: undefined });
  }, [setUrlState]);

  const handleMetricChange = useCallback((metric: MetricType) => {
    if (metric !== selectedMetric) {
      beginMetricSwitch(metric);
      track("metric_change", { metric });
    }
    setSelectedMetric(metric);
    hasUserInteractedRef.current = true;
    setUrlState({ metric, zip: selectedZip?.zipCode });
  }, [selectedZip, selectedMetric, setUrlState]);

  const handleMetricMenuOpen = () => {
    if (installed.current) prefetchPaints(installed.current.manifest);
  };

  const handleAutoScaleChange = useCallback((enabled: boolean) => {
    startDetails();
    setAutoScale(enabled);
    track("auto_scale_toggle", { enabled });
  }, [startDetails]);

  const autoScaleRef = useLatest(autoScale);

  // A navigation may arrive before the snapshot. Restore its ZIP once details exist.
  useEffect(() => {
    if (initialLoadRef.current || !core) return;
    initialLoadRef.current = true;
    const { zip, compare, lat, zoom, bounds } = navigationState;
    const row = lookUp(core, zip);
    const other = row && lookUp(core, compare);
    if (row) {
      trackSelection(row, "link");
      const flyTo = lat === undefined && zoom === undefined && !bounds;
      updatePanel({
        ...selectedPanel(row), ...(other && { mode: "compare", compareZip: other }),
        searchZip: flyTo ? row.zipCode : "", flyTo,
      });
    } else updatePanel({ ...closedPanel, searchZip: "" });
    if (zip || compare) setUrlState({ zip: row?.zipCode, compare: other?.zipCode });
  }, [core, navigationState, setUrlState]);

  // Viewport rows from real polygon bounds; a flat scan (~0.1 ms), no index.
  const recomputeVisible = useCallback((
    loaded: () => readonly string[], bounds: maplibregl.LngLatBounds | null,
  ) => {
    // `loaded()` queries every loaded tile, so only the auto-scale path calls it.
    setVisibleRows(autoScaleRef.current && core && bounds ? visibleZipRows(loaded(), core, bounds) : null);
  }, [core, autoScaleRef]);

  const handleMapMove = useCallback((
    loaded: () => readonly string[],
    bounds: maplibregl.LngLatBounds,
    view?: { lat: number; lng: number; zoom: number },
    reset?: boolean,
  ) => {
    lastMove.current = { bounds, loaded };
    recomputeVisible(loaded, bounds);

    // Through the same debounced writer, so a pending write cannot put the old view back.
    // Before the interaction check: a shared link reset untouched kept its view in the URL.
    if (reset) {
      setUrlState({ lat: undefined, lng: undefined, zoom: undefined, bounds: undefined }, true);
      return;
    }
    if (!hasUserInteractedRef.current) return;
    // 4 dp is ~11 m; full float precision made every shared link 60 characters longer.
    const r = (x: number, dp: number) => Number(x.toFixed(dp));
    const v = view ?? {
      lat: (bounds.getSouth() + bounds.getNorth()) / 2,
      lng: (bounds.getWest() + bounds.getEast()) / 2,
      zoom: Math.log2(360 / Math.abs(bounds.getEast() - bounds.getWest())),
    };
    setUrlState({ lat: r(v.lat, 4), lng: r(v.lng, 4), zoom: r(v.zoom, 2), bounds: undefined }, true);
  }, [recomputeVisible, setUrlState]);

  const handleUserInteraction = useCallback(() => {
    hasUserInteractedRef.current = true;
  }, []);

  const refreshVisible = useCallback(() => {
    if (autoScaleRef.current && lastMove.current) {
      recomputeVisible(lastMove.current.loaded, lastMove.current.bounds);
    }
  }, [recomputeVisible, autoScaleRef]);

  // Toggling on re-reads the last move's tiles and bounds instead of waiting for a pan.
  useEffect(() => {
    if (autoScale) refreshVisible();
    else setVisibleRows(null);
  }, [autoScale, selectedMetric, refreshVisible]);

  // A new class source bumps its epoch and repaints every ZIP, so the two modes cannot overlap.
  const nationalSource = useMemo(() => {
    // Keep existing colors and hide legend values until the requested table arrives.
    if (!paint || paint.metric !== selectedMetric) return null;
    return new PaintTableSource(
      paint, manifest?.classing?.[selectedMetric]?.breaks, core?.zips ?? paint.zips(), selectedMetric,
    );
  }, [paint, manifest, core, selectedMetric]);
  const classSource: ClassSource | null = useMemo(() => {
    if (nationalSource && paint && autoScale && store?.hasMetricPack(selectedMetric) && visibleRows?.length) {
      return new ViewportClassSource(store, paint, selectedMetric, visibleRows, manifest?.classing?.[selectedMetric] ?? {});
    }
    return nationalSource;
  }, [nationalSource, paint, manifest, store, selectedMetric, autoScale, visibleRows]);

  if (loadError && !paint) {
    return (
      <div className="w-full h-screen-safe bg-dashboard-bg flex items-center justify-center">
        <div className="bg-card p-8 rounded-lg shadow-lg max-w-md text-center">
          <h2 className="text-xl font-bold text-foreground mb-2">Unable to Load Data</h2>
          <p className="text-muted-foreground mb-4">{loadError}</p>
          <button onClick={() => window.location.reload()}
            className="px-4 py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 transition-colors"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  const classing = manifest?.classing?.[selectedMetric] ?? null;
  const totalOutliers = outlierCount(manifest);
  const zillow = selectedMetric.startsWith("zhvi");
  const source = zillow ? "Zillow" : "Redfin";
  const { lng, lat, zoom, bounds } = initialUrlState;
  const sidebar = (
    <Sidebar isOpen={sidebarOpen || (isMobile && !!sheetZip)} zipData={isMobile ? sheetZip : selectedZip}
      store={store} manifest={manifest} onClose={handleSidebarClose} selectedMetric={selectedMetric}
      mode={mode} onModeChange={handleModeChange} compareZip={compareZip}
      onCompareZipChange={setCompareZip} />
  );

  return (
    <div className="w-full h-screen-safe bg-dashboard-bg overflow-hidden flex flex-col">
      <a href="#main-map"
        className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-[9999] focus:bg-primary focus:text-primary-foreground focus:px-4 focus:py-2 focus:rounded-md">
        Skip to map
      </a>

      {/* Sponsor banner, off for now and kept on purpose: do not remove. See SponsorBanner.tsx. */}
      {/* {showSponsorBanner && <SponsorBanner onClose={() => setShowSponsorBanner(false)} />} */}
      {!embed && <TopBar
        dates={{ last_updated_utc: manifest?.generated_utc ?? null,
          period_end: manifest?.redfin.period_end ?? null,
          zhvi_period_end: manifest?.zhvi.period_end ?? null }}
        selectedMetric={selectedMetric}
        onMetricChange={handleMetricChange}
        onMetricMenuOpen={handleMetricMenuOpen}
        onSearch={handleSearch}
        onSearchSubmit={startDetails}
        store={core}
        onPlaceSearch={handlePlaceSearch}
        hideMobileControls={isMobile && isExportMode}
      >
        <MapExport
          store={complete ? store : null}
          onOpen={startDetails}
          selectedMetric={selectedMetric}
          // Exports use the national breaks for comparability.
          breaks={classing?.breaks ?? null} classing={classing}
          onExportModeChange={setIsExportMode}
        />
      </TopBar>}
      {manifest && !embed && (
        <details className="xl:hidden bg-dashboard-panel px-3 py-1 text-xs border-b">
          <summary className="cursor-pointer">
            {source}: {formatPeriod(zillow ? manifest.zhvi.period_end : manifest.redfin.period_end)}
          </summary>
          <p>Zillow monthly index: {formatPeriod(manifest.zhvi.period_end)}.</p>
          <p>Redfin window: {formatRedfinWindow(manifest.redfin.period_end)}.</p>
        </details>
      )}
      {detailsError && (
        <div role="alert" className="bg-amber-50 px-3 py-2 text-sm text-amber-950">
          ZIP details could not load.
          <button className="ml-2 underline" onClick={() => setDetailsAttempt(n => n + 1)}>Retry details</button>
          <button className="ml-2 underline" onClick={() => window.location.reload()}>Reload release</button>
        </div>
      )}
      <div className="flex flex-1 relative min-h-[400px] overflow-hidden">
        {isMobile ? (
          <MobileBottomSheet isOpen={sidebarOpen} onClose={handleSidebarClose} onExited={handleSheetExited}
            peek={mode === "compare" && !compareZip}>
            {sidebar}
          </MobileBottomSheet>
        ) : (
          <div className="flex absolute top-0 bottom-0 left-0 z-20 flex-col">{sidebar}</div>
        )}
        <div className="flex-1 relative">
          <div id="main-map" className="absolute inset-0 min-h-[400px]">
            <MapLibreMap selectedMetric={selectedMetric} onZipSelect={handleZipSelect}
              selectedZip={sidebarOpen ? selectedZip?.zipCode : undefined}
              comparedZip={sidebarOpen ? compareZip?.zipCode : undefined}
              sheetOpen={isMobile && sidebarOpen} manifest={manifest} searchZip={searchZip}
              searchTrigger={searchTrigger} metroHighlight={metroHighlight} store={store} coreStore={core}
              onFullColour={startDetails} onMapClick={startDetails} isLoading={isLoading}
              loadingProgress={progress} classSource={classSource} onMapMove={handleMapMove}
              onZipTilesLoaded={refreshVisible} onUserInteraction={handleUserInteraction}
              showLisa={showLisa}
              initialCenter={lng !== undefined && lat !== undefined ? [lng, lat] : undefined}
              initialZoom={zoom} initialBounds={bounds} navigationView={navigationView} />
          </div>
          {embed && (
            <EmbedCredit label={PAINTED_METRICS[selectedMetric]?.label ?? selectedMetric} source={source}
              bottom={isMobile} />
          )}
          {!isExportMode && (
            <div className={`absolute ${isMobile ? 'top-4 left-4' : 'bottom-4 right-4'} ${isMobile ? 'w-auto' : 'w-64'} z-[10] pointer-events-auto`}>
              <Legend
                selectedMetric={selectedMetric}
                folded={isMobile && sidebarOpen}
                breaks={classSource?.breaks ?? null}
                autoScale={autoScale}
                onAutoScaleChange={handleAutoScaleChange}
                showLisa={showLisa}
                onShowLisaChange={core ? setShowLisa : undefined}
                reliability={manifest ? {
                  rankableShare: manifest.noise.rankable_zips / manifest.noise.reporting_zips,
                  impliedN: manifest.noise.rankable_n_implied,
                } : null}
                outliers={totalOutliers !== null ? { total: totalOutliers } : null}
                // Counts describe the published breaks, so withhold them under auto-scale.
                classCounts={autoScale ? null : classing?.class_counts ?? null}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
