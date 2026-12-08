import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import type * as maplibregl from "maplibre-gl";
import { useDataWorker } from "@/hooks/useDataWorker";
import { ZipData } from "./map/types";
import { MapExport } from "@/components/MapExport";
import { dataUrl } from "@/lib/data-url";
import {
  PaintTableSource,
  ViewportClassSource,
  visibleZipRows,
  type ClassSource,
} from "@/lib/class-source";
import { CHOROPLETH_COLORS } from "@/lib/choropleth";
import { boot, takeSnapshotPrefetch, fetchManifest, fetchPaint, prefetchPaints, outlierCount, type Manifest } from "@/lib/manifest";
import { PaintTable } from "@/lib/paint-table";
import { ZipTable } from "@/lib/zip-table";
import { useIsMobile } from "@/hooks/use-mobile";
import { toast } from "@/hooks/use-toast";
import { TopBar } from "./TopBar";
import { MapLibreMap } from "./MapLibreMap";
import { Legend } from "./Legend";
import { Sidebar } from "./Sidebar";
import { MetricType } from "./MetricSelector";
import { useUrlState, parseView } from "@/hooks/useUrlState";
import { setHistoryRelease } from "@/lib/history";
import { formatPeriod, formatRedfinWindow } from "@/lib/data-dates";
import { PAINTED_METRICS } from "@/lib/metrics";
import { MobileBottomSheet } from "./MobileBottomSheet";
import { beginMetricSwitch, mark } from "@/lib/perf";
import { buildMetroIndex, metroBounds } from "@/lib/metros";
import type { MetroHighlight } from "./MapLibreMap";
import { track, trackOnce } from "@/lib/analytics";
import { EmbedCredit } from "./Embed";
import { isEmbed } from "@/lib/embed";

function readUrlParams(search: string) {
  const params = new URLSearchParams(search);
  return {
    zip: params.get('zip') || undefined,
    // Unvalidated, a real but unpainted metric labelled the ZHVI fallback table with its name.
    metric: Object.prototype.hasOwnProperty.call(PAINTED_METRICS, params.get('metric') ?? '')
      ? params.get('metric')!
      : undefined,
    ...parseView(params),
  };
}

export function HousingDashboard() {
  const isMobile = useIsMobile();
  const { setUrlState, navigation } = useUrlState();
  const [initialUrlState] = useState(() => readUrlParams(navigation.search));
  const [embed] = useState(() => isEmbed(navigation.search));
  const navigationState = useMemo(() => readUrlParams(navigation.search), [navigation]);
  const initialNavigation = useRef(navigation);
  const navigationView = useMemo(() => navigation === initialNavigation.current
    ? undefined : parseView(new URLSearchParams(navigation.search)), [navigation]);

  const [selectedMetric, setSelectedMetric] = useState<MetricType>((initialUrlState.metric as MetricType) || "zhvi");
  const [selectedZip, setSelectedZip] = useState<ZipData | null>(null);
  // Sheet body lags selectedZip by one close animation so the slide-down is not empty.
  const [sheetZip, setSheetZip] = useState<ZipData | null>(null);
  // Compare mode lives here, not in `Sidebar`: a map click in compare mode must set the
  // comparison ZIP rather than replace the primary one, and closing the panel must reset it.
  const [mode, setMode] = useState<"detail" | "compare">("detail");
  const [compareZip, setCompareZip] = useState<ZipData | null>(null);
  const [searchZip, setSearchZip] = useState<string>("");
  const [searchTrigger, setSearchTrigger] = useState<number>(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isExportMode, setIsExportMode] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState(false);
  const [detailsAttempt, setDetailsAttempt] = useState(0);
  const [autoScale, setAutoScale] = useState(false);
  const [showLisa, setShowLisa] = useState(false);

  // Two independent artifacts, and the whole point is that they arrive
  // independently. The paint table colours the map; the snapshot backs hover,
  // search, the sidebar and export. Nothing waits for the snapshot to paint.
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [paint, setPaint] = useState<PaintTable | null>(null);
  const [store, setStore] = useState<ZipTable | null>(null);
  const [visibleRows, setVisibleRows] = useState<Int32Array | null>(null);

  const lastBoundsRef = useRef<maplibregl.LngLatBounds | null>(null);
  const lastLoadedRef = useRef<(() => readonly string[]) | null>(null);
  const initialLoadRef = useRef(false);
  const hasUserInteractedRef = useRef(false);

  const { processData, isLoading, progress } = useDataWorker();

  useEffect(() => {
    if (embed) {
      let host: string | undefined;
      try { host = document.referrer ? new URL(document.referrer).hostname : undefined; } catch { /* opaque referrer */ }
      trackOnce("embed_view", { metric: initialUrlState.metric ?? "zhvi", embed_host: host });
      return;
    }
    const { zip, metric, lat, zoom } = initialUrlState;
    const hasView = lat !== undefined || zoom !== undefined;
    if (zip || metric || hasView) {
      trackOnce("deep_link_open", { metric: metric ?? "zhvi", has_zip: !!zip, has_view: hasView });
    }
  }, [embed, initialUrlState]);

  // Only external navigation restores state; our own pan writes must not move the camera.
  useEffect(() => {
    initialLoadRef.current = false;
    hasUserInteractedRef.current = false;
    setSelectedMetric((navigationState.metric as MetricType) || "zhvi");
    setMode("detail");
    setCompareZip(null);
    const raw = new URLSearchParams(navigation.search).get("metric");
    if (raw != null && !Object.prototype.hasOwnProperty.call(PAINTED_METRICS, raw)) {
      setUrlState({ metric: "zhvi" });
    }
  }, [navigation, navigationState, setUrlState]);

  // --- The paint path: manifest + one 100,000-byte table ---------------------
  // The manifest in use, and the metric the table on the map belongs to.
  const manifestRef = useRef<Manifest | null>(null);
  const paintedMetricRef = useRef<MetricType | null>(null);

  useEffect(() => {
    let alive = true;

    // Refuses to paint rather than painting a lie: a wrong byteLength or a class count the
    // ramp cannot render means the legend and the map would disagree about a colour.
    const build = (buf: ArrayBuffer, mf: Manifest) =>
      PaintTable.from(buf, selectedMetric, mf.classes, CHOROPLETH_COLORS.length);

    (async () => {
      let mf: Manifest;
      let table: PaintTable;
      try {
        try {
          // index.html started both fetches in one tick before the bundle parsed.
          const booted = manifestRef.current ? null : await boot();
          mf = manifestRef.current ?? booted?.manifest ?? (await fetchManifest());
          const buf =
            booted && booted.metric === selectedMetric
              ? booted.paint
              : await fetchPaint(mf, selectedMetric);
          table = build(buf, mf);
        } catch (stale) {
          // Each release deletes the previous paint files. A manifest cached for Pages'
          // 10 minutes, or held by a tab left open across a release, names deleted files.
          console.warn("[HousingDashboard] paint table failed, refetching the manifest:", stale);
          mf = await fetchManifest(true);
          table = build(await fetchPaint(mf, selectedMetric), mf);
        }
      } catch (err) {
        console.error("[HousingDashboard] paint table failed:", err);
        if (!alive) return;
        const previous = paintedMetricRef.current;
        if (previous && previous !== selectedMetric) {
          // Keeping the old table under the new name painted one metric with another's legend.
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
      manifestRef.current = mf;
      paintedMetricRef.current = selectedMetric;
      setManifest(mf);
      setPaint(table);
    })();

    return () => { alive = false; };
  }, [selectedMetric, setUrlState]);

  // --- The interaction path: the snapshot, off the critical path -------------
  useEffect(() => {
    if (!manifest) return;
    let alive = true;
    setStore(null);
    setSelectedZip(null);
    setSheetZip(null);
    setCompareZip(null);
    setDetailsError(false);

    (async () => {
      const url = dataUrl(manifest.assets.snapshot);
      // Once only: the buffer is transferred below and this component remounts
      // on browser Back out of the methodology route. See takeSnapshotPrefetch.
      const early: ArrayBuffer | null = detailsAttempt === 0 ? await takeSnapshotPrefetch() : null;

      try {
        let result = await processData(
          { type: "LOAD_SNAPSHOT", data: { url, prefetchedBuffer: early ?? undefined } },
          // Without the prefetch the timer also covers a ~2.5 MB download, ~50 s on slow 3G.
          { transfer: early ? [early] : [], timeout: early ? 30_000 : 120_000 },
        );
        const matches = () => manifest.release_id
          ? result.header.release_id === manifest.release_id
          : result.header.built_utc === manifest.generated_utc;
        if (!matches() && early) {
          result = await processData({ type: "LOAD_SNAPSHOT", data: { url } }, { timeout: 120_000 });
        }
        if (!matches()) throw new Error("Data release changed. Reload to use the latest release.");
        if (!alive) return;
        setHistoryRelease(manifest);
        setStore(ZipTable.from(result.header, result.buffers));
        mark("data:storeReady");
      } catch (error: unknown) {
        console.error("[HousingDashboard] Failed to load housing data:", error);
        // A failed snapshot degrades hover and search; it does NOT blank the map,
        // because the paint table is what colours it. Only surface a full-page
        // error if the paint path also failed.
        if (alive) {
          setDetailsError(true);
        }
      }
    })();

    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifest?.release_id, manifest?.generated_utc, detailsAttempt]);

  // A map click in compare mode means "compare against this one", not "switch to
  // this one". The URL keeps naming the primary ZIP: it is what the panel is
  // about, and a shared link should reopen on it.
  const handleZipSelect = useCallback((zip: ZipData, method: "map" | "search" = "map") => {
    initialLoadRef.current = true;
    hasUserInteractedRef.current = true;
    setSidebarOpen(true);
    if (mode === "compare" && zip.zipCode !== selectedZip?.zipCode) {
      setCompareZip(zip);
      return;
    }
    if (zip.zipCode !== selectedZip?.zipCode) {
      track("zip_select", { state: zip.state ?? undefined, metro: zip.metro ?? undefined, method });
    }
    setSelectedZip(zip);
    setSheetZip(zip);
    setUrlState({ zip: zip.zipCode, metric: selectedMetric });
  }, [mode, selectedZip, selectedMetric, setUrlState]);

  const metroIndex = useMemo(() => (store ? buildMetroIndex(store) : null), [store]);
  const [metroHighlight, setMetroHighlight] = useState<MetroHighlight | null>(null);

  // A fresh object per pick, so picking the same metro again refits the camera.
  const handleMetroSearch = useCallback((metro: string | null) => {
    const zips = metro && store ? metroIndex?.zipsOf.get(metro) : undefined;
    if (!metro || !zips || !store) {
      setMetroHighlight(null);
      return;
    }
    hasUserInteractedRef.current = true;
    track("search", { search_type: "metro", search_term: metro, found: true });
    setMetroHighlight({ name: metro, zips, bounds: metroBounds(store, zips) });
  }, [store, metroIndex]);

  const handleSearch = useCallback((zip: string) => {
    hasUserInteractedRef.current = true;

    // Search selects like a map click, obeying the same compare-mode rule.
    const row = store?.get(zip);
    if (store) track("search", { search_type: "zip", found: !!row });
    if (row) {
      setSearchZip(row.zipCode);
      setSearchTrigger(prev => prev + 1);
      handleZipSelect(row, "search");
      return;
    }

    // A miss was silent, which reads as a broken search box rather than as an
    // answer. The two cases are different and the reader can act on both.
    toast(
      store
        ? {
            title: `No data for ZIP ${zip}`,
            description:
              "Check the code, or try a nearby one. Not every ZIP code has a housing market either source reports on.",
          }
        : {
            title: "Still loading ZIP details",
            description: "The map is ready but the data behind it is not. Try again in a moment.",
          },
    );
  }, [store, handleZipSelect]);

  // Closing the panel ends compare mode. The next ZIP the user clicks opens on
  // its details, which is what closing a panel means everywhere else.
  // selectedZip clears now (outline/URL); sheetZip clears after the mobile close animation.
  const handleSidebarClose = useCallback(() => {
    initialLoadRef.current = true;
    setSidebarOpen(false);
    setSelectedZip(null);
    setSearchZip("");
    setMode("detail");
    setCompareZip(null);
    setUrlState({ zip: undefined });
    if (!isMobile) setSheetZip(null);
  }, [setUrlState, isMobile]);

  const handleSheetExited = useCallback(() => {
    setSheetZip(null);
  }, []);

  const handleModeChange = useCallback((next: "detail" | "compare") => {
    setMode(next);
    if (next === "detail") setCompareZip(null);
    else track("compare_open");
  }, []);

  const handleMetricChange = useCallback((metric: MetricType) => {
    if (metric !== selectedMetric) {
      beginMetricSwitch(metric);
      track("metric_change", { metric });
    }
    setSelectedMetric(metric);
    hasUserInteractedRef.current = true;
    setUrlState({ metric, zip: selectedZip?.zipCode });
  }, [selectedZip, selectedMetric, setUrlState]);

  const handleMetricMenuOpen = useCallback(() => {
    if (manifestRef.current) prefetchPaints(manifestRef.current);
  }, []);

  const handleAutoScaleChange = useCallback((enabled: boolean) => {
    setAutoScale(enabled);
    track("auto_scale_toggle", { enabled });
  }, []);

  const autoScaleRef = useRef(autoScale);
  useEffect(() => { autoScaleRef.current = autoScale; }, [autoScale]);

  // A navigation may arrive before the snapshot. Restore its ZIP once details exist.
  useEffect(() => {
    const initialZip = navigationState.zip;
    if (!initialLoadRef.current && store) {
      initialLoadRef.current = true;
      const row = initialZip && /^\d{1,5}$/.test(initialZip) ? store.get(initialZip) : null;
      if (row) {
        track("zip_select", { state: row.state ?? undefined, metro: row.metro ?? undefined, method: "link" });
        setSelectedZip(row);
        setSheetZip(row);
        setSidebarOpen(true);
        if (navigationState.lat === undefined && navigationState.zoom === undefined) {
          setSearchZip(row.zipCode);
          setSearchTrigger(prev => prev + 1);
        } else {
          setSearchZip("");
        }
        setUrlState({ zip: row.zipCode });
      } else {
        setSelectedZip(null);
        setSheetZip(null);
        setSidebarOpen(false);
        setSearchZip("");
        if (initialZip) setUrlState({ zip: undefined });
      }
    }
  }, [store, navigationState, setUrlState]);

  // Viewport rows from real polygon bounds; a flat scan (~0.1 ms), no index.
  const recomputeVisible = useCallback((
    loaded: () => readonly string[], bounds: maplibregl.LngLatBounds | null,
  ) => {
    if (!autoScaleRef.current || !store || !bounds) {
      setVisibleRows(null);
      return;
    }
    // `loaded()` queries every loaded tile, so only the auto-scale path calls it.
    setVisibleRows(visibleZipRows(loaded(), store, bounds));
  }, [store]);

  const handleMapMove = useCallback((
    loaded: () => readonly string[],
    bounds: maplibregl.LngLatBounds,
    view?: { lat: number; lng: number; zoom: number },
    reset?: boolean,
  ) => {
    lastBoundsRef.current = bounds;
    lastLoadedRef.current = loaded;
    recomputeVisible(loaded, bounds);

    // Through the same debounced writer, so a pending write cannot put the old view back.
    // Before the interaction check: a shared link reset untouched kept its view in the URL.
    if (reset) {
      setUrlState({ lat: undefined, lng: undefined, zoom: undefined }, true);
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
    setUrlState({ lat: r(v.lat, 4), lng: r(v.lng, 4), zoom: r(v.zoom, 2) }, true);
  }, [recomputeVisible, setUrlState]);

  const handleUserInteraction = useCallback(() => {
    hasUserInteractedRef.current = true;
  }, []);

  const refreshVisible = useCallback(() => {
    if (!autoScaleRef.current) return;
    const loaded = lastLoadedRef.current;
    const bounds = lastBoundsRef.current;
    if (loaded && bounds) recomputeVisible(loaded, bounds);
  }, [recomputeVisible]);

  // Toggling on re-reads the last move's tiles and bounds instead of waiting for a pan.
  useEffect(() => {
    if (!autoScale) {
      setVisibleRows(null);
      return;
    }
    refreshVisible();
  }, [autoScale, selectedMetric, refreshVisible]);

  // EXACTLY ONE class authority is live at a time. Constructing a source bumps
  // its epoch; the painter sees a new epoch and rewrites the full ZIP set, so the
  // two modes can never overlap or leave stale colours behind.
  const classSource: ClassSource | null = useMemo(() => {
    // Keep existing colors and hide legend values until the requested table arrives.
    if (!paint || paint.metric !== selectedMetric) return null;
    const spec = manifest?.classing?.[selectedMetric];
    const breaks = spec?.breaks;

    if (autoScale && store && visibleRows && visibleRows.length > 0) {
      // The scheme and the break gate travel with the breaks. Auto-scale re-cuts
      // the pipeline's own scheme on a smaller sample; it never picks its own.
      return new ViewportClassSource(store, paint, selectedMetric, visibleRows, spec ?? {});
    }
    // The paint table can answer for every ZIP it has a byte for, which is the
    // full national set — it does not need the snapshot to have arrived.
    return new PaintTableSource(
      paint, breaks, store ? store.zips : paint.zips(), selectedMetric,
    );
  }, [paint, manifest, store, selectedMetric, autoScale, visibleRows]);

  // Only a failure of BOTH paths is fatal. A dead snapshot with a live paint
  // table still shows the map.
  if (loadError && !paint) {
    return (
      <div className="w-full h-screen-safe bg-dashboard-bg flex items-center justify-center">
        <div className="bg-card p-8 rounded-lg shadow-lg max-w-md text-center">
          <h2 className="text-xl font-bold text-foreground mb-2">Unable to Load Data</h2>
          <p className="text-muted-foreground mb-4">{loadError}</p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 transition-colors"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-screen-safe bg-dashboard-bg overflow-hidden flex flex-col">
      <a
        href="#main-map"
        className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-[9999] focus:bg-primary focus:text-primary-foreground focus:px-4 focus:py-2 focus:rounded-md"
      >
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
        metros={metroIndex?.names}
        onMetroSearch={handleMetroSearch}
        // Sheet open still needs metric + search; only export owns the screen.
        hideMobileControls={isMobile && isExportMode}
      >
        <MapExport
          store={store}
          selectedMetric={selectedMetric}
          // Published national breaks, not the viewport cut, so exports are comparable.
          breaks={manifest?.classing?.[selectedMetric]?.breaks ?? null}
          classing={manifest?.classing?.[selectedMetric] ?? null}
          onExportModeChange={setIsExportMode}
        />
      </TopBar>}
      {manifest && !embed && (
        <details className="xl:hidden bg-dashboard-panel px-3 py-1 text-xs border-b">
          <summary className="cursor-pointer">
            {selectedMetric.startsWith("zhvi") ? "Zillow" : "Redfin"}: {formatPeriod(
              selectedMetric.startsWith("zhvi") ? manifest.zhvi.period_end : manifest.redfin.period_end)}
          </summary>
          <p>Zillow monthly index: {formatPeriod(manifest.zhvi.period_end)}.</p>
          <p>Redfin window: {formatRedfinWindow(manifest.redfin.period_end)}.</p>
        </details>
      )}
      {detailsError && (
        <div role="alert" className="bg-amber-50 px-3 py-2 text-sm text-amber-950">
          ZIP details could not load. Search and export are unavailable.
          <button className="ml-2 underline" onClick={() => setDetailsAttempt(n => n + 1)}>Retry details</button>
          <button className="ml-2 underline" onClick={() => window.location.reload()}>Reload release</button>
        </div>
      )}
      <div className="flex flex-1 relative min-h-[400px] overflow-hidden">
        {isMobile && (
          <MobileBottomSheet
            isOpen={sidebarOpen}
            onClose={handleSidebarClose}
            onExited={handleSheetExited}
            // Picking the second ZIP by tapping the map needs the map in view.
            peek={mode === "compare" && !compareZip}
          >
            <Sidebar
              isOpen={sidebarOpen || !!sheetZip}
              zipData={sheetZip}
              store={store}
              onClose={handleSidebarClose}
              selectedMetric={selectedMetric}
              mode={mode}
              onModeChange={handleModeChange}
              compareZip={compareZip}
              onCompareZipChange={setCompareZip}
            />
          </MobileBottomSheet>
        )}

        {!isMobile && (
          <div className="flex absolute top-0 bottom-0 left-0 z-20 flex-col">
            <Sidebar
              isOpen={sidebarOpen}
              onClose={handleSidebarClose}
              zipData={selectedZip}
              store={store}
              selectedMetric={selectedMetric}
              mode={mode}
              onModeChange={handleModeChange}
              compareZip={compareZip}
              onCompareZipChange={setCompareZip}
            />
          </div>
        )}
        <div className="flex-1 relative">
          <div id="main-map" className="absolute inset-0 min-h-[400px]">
            <MapLibreMap
              selectedMetric={selectedMetric}
              onZipSelect={handleZipSelect}
              selectedZip={sidebarOpen ? selectedZip?.zipCode : undefined}
              searchZip={searchZip}
              searchTrigger={searchTrigger}
              metroHighlight={metroHighlight}
              store={store}
              isLoading={isLoading}
              loadingProgress={progress}
              classSource={classSource}
              onMapMove={handleMapMove}
              onZipTilesLoaded={refreshVisible}
              onUserInteraction={handleUserInteraction}
              showLisa={showLisa}
              initialCenter={initialUrlState.lng !== undefined && initialUrlState.lat !== undefined ? [initialUrlState.lng, initialUrlState.lat] : undefined}
              initialZoom={initialUrlState.zoom}
              navigationView={navigationView}
            />
          </div>
          {embed && (
            <EmbedCredit
              label={PAINTED_METRICS[selectedMetric]?.label ?? selectedMetric}
              source={selectedMetric.startsWith("zhvi") ? "Zillow" : "Redfin"}
              bottom={isMobile}
            />
          )}
          {!isExportMode && (
            <div className={`absolute ${isMobile ? 'top-4 left-4' : 'bottom-4 right-4'} ${isMobile ? 'w-auto' : 'w-64'} z-[10] pointer-events-auto`}>
              <Legend
                selectedMetric={selectedMetric}
                breaks={classSource?.breaks ?? null}
                autoScale={autoScale}
                onAutoScaleChange={handleAutoScaleChange}
                showLisa={showLisa}
                onShowLisaChange={store ? setShowLisa : undefined}
                reliability={manifest ? {
                  rankableShare: manifest.noise.rankable_zips / manifest.noise.reporting_zips,
                  impliedN: manifest.noise.rankable_n_implied,
                } : null}
                outliers={outlierCount(manifest) !== null
                  ? { total: outlierCount(manifest)! }
                  : null}
                // Counts describe the published breaks, so withhold them under auto-scale.
                classCounts={
                  autoScale ? null : manifest?.classing?.[selectedMetric]?.class_counts ?? null
                }
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
