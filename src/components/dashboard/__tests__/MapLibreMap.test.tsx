import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, fireEvent, screen } from "@testing-library/react";
import { MapLibreMap } from "../MapLibreMap";
import * as maplibregl from "maplibre-gl";
import type { ZipTable } from "@/lib/zip-table";
import type { ZipData } from "../map/types";

type MockLayer = { id: string; type?: string; source?: string; paint?: Record<string, unknown>; layout?: object };

// Hoisted so vi.mock (which is hoisted to the top of the module) can access these.
const mocks = vi.hoisted(() => {
  const mockResize = vi.fn();
  const mockTriggerRepaint = vi.fn();
  const mockSetStyle = vi.fn();

  class MockMap {
    static lastInstance: MockMap | null = null;
    /** False models a basemap that has yet to return its style. */
    static autoStyleLoad = true;
    handlers: Record<string, Array<(payload?: unknown) => void>> = {};
    sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
    layers = new Map<string, MockLayer>();
    setFeatureState = vi.fn();
    flyTo = vi.fn();
    jumpTo = vi.fn();
    fitBounds = vi.fn();
    paintWrites = vi.fn();
    setPaintProperty = this.paintWrites;
    setLayoutProperty = vi.fn();

    constructor(public options: { style?: unknown } = {}) {
      MockMap.lastInstance = this;
    }

    setStyle(style: unknown, options?: unknown) {
      mockSetStyle(style, options);
      this.sources.clear();
      this.layers.clear();
      if (MockMap.autoStyleLoad || typeof style === "object") {
        setTimeout(() => this.emit("style.load"), 0);
      }
    }

    on(event: string, cb: (payload?: unknown) => void) {
      if (!this.handlers[event]) this.handlers[event] = [];
      this.handlers[event].push(cb);
    }

    off(event: string, cb: (payload?: unknown) => void) {
      this.handlers[event] = (this.handlers[event] || []).filter(h => h !== cb);
    }

    once(event: string, cb: (payload?: unknown) => void) {
      const onceHandler = (payload?: unknown) => {
        cb(payload);
        this.handlers[event] = (this.handlers[event] || []).filter((h) => h !== onceHandler);
      };
      this.on(event, onceHandler);
    }

    emit(event: string, payload?: unknown) {
      (this.handlers[event] || []).forEach((cb) => cb(payload));
    }

    addControl(control: { onAdd?: (map: unknown) => HTMLElement }) {
      const el = control.onAdd?.(this);
      if (el) document.body.appendChild(el);
    }
    getCenter() {
      return { lat: 0, lng: 0 };
    }
    getBounds() {
      // `onMapMove` now takes real LngLatBounds: the viewport filter compares
      // against per-ZIP polygon bounds rather than a centroid box.
      return {
        toArray: () => [
          [-1, -1],
          [1, 1],
        ] as [[number, number], [number, number]],
        getWest: () => -1,
        getSouth: () => -1,
        getEast: () => 1,
        getNorth: () => 1,
      };
    }
    querySourceFeatures() {
      return [] as Array<{ id?: string }>;
    }
    getZoom = vi.fn(() => 5);
    getCanvas() {
      return { style: {} };
    }
    queryRenderedFeatures = vi.fn(() => [] as Array<{ properties: Record<string, unknown> }>);
    isSourceLoaded = vi.fn(() => true);
    resize() {
      mockResize();
    }
    triggerRepaint() {
      mockTriggerRepaint();
    }
    remove() {}
    isStyleLoaded() {
      return true;
    }
    loaded() {
      return true;
    }
    addSource(id: string) {
      this.sources.set(id, { setData: vi.fn() });
    }
    getSource(id: string) {
      return this.sources.get(id);
    }
    addLayer = vi.fn((layer: MockLayer) => {
      this.layers.set(layer.id, layer);
    });
    getLayer(id: string) {
      return this.layers.get(id);
    }
    getStyle() {
      return { layers: [...this.layers.values()] };
    }
    scrollZoom = { setZoomRate() {}, setWheelZoomRate() {} };
  }

  class MockPopup {
    setLngLat() {
      return this;
    }
    setDOMContent() {
      return this;
    }
    addTo() {
      return this;
    }
    isOpen() { return true; }
    remove() {}
  }

  return { MockMap, MockPopup, mockResize, mockTriggerRepaint, mockSetStyle };
});

afterEach(() => vi.useRealTimers());

interface MockMapLibreModule {
  Map: typeof mocks.MockMap;
  Popup: typeof mocks.MockPopup;
  AttributionControl: new () => unknown;
  NavigationControl: new () => unknown;
  setWorkerUrl: (url: string) => void;
  addProtocol: (scheme: string, handler: unknown) => void;
  __getLastMap: () => InstanceType<typeof mocks.MockMap> | null;
  __getMockResize: () => ReturnType<typeof vi.fn>;
  __getMockTriggerRepaint: () => ReturnType<typeof vi.fn>;
}

vi.mock("maplibre-gl", () => {
  const mod: MockMapLibreModule = {
    Map: mocks.MockMap,
    Popup: mocks.MockPopup,
    AttributionControl: class {},
    NavigationControl: class { onAdd() { return document.createElement("div"); } onRemove() {} },
    setWorkerUrl: () => undefined,
    addProtocol: () => undefined,
    __getLastMap: () => mocks.MockMap.lastInstance,
    __getMockResize: () => mocks.mockResize,
    __getMockTriggerRepaint: () => mocks.mockTriggerRepaint,
  };
  return { ...mod, default: mod };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.MockMap.autoStyleLoad = true;
  // Ensure container has size so map initializes
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 600 });

  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
});

describe("MapLibreMap", () => {
  const selectionProps = {
    selectedMetric: "zhvi", onZipSelect: vi.fn(), store: null,
    isLoading: false, classSource: null, onMapMove: vi.fn(),
  };

  it("installs ZIP layers at style load, adjusts only basemap labels, and reports the initial view once", () => {
    vi.useRealTimers();
    mocks.MockMap.autoStyleLoad = false;
    performance.clearMarks("map:styleLoad");
    performance.clearMarks("map:firstTiles");
    const onMapMove = vi.fn();
    const onZipTilesLoaded = vi.fn();
    render(<MapLibreMap {...selectionProps} onMapMove={onMapMove} onZipTilesLoaded={onZipTilesLoaded} />);
    const map = mocks.MockMap.lastInstance!;
    expect(map.getSource("zips")).toBeUndefined();
    map.emit("idle");
    expect(performance.getEntriesByName("map:firstTiles")).toHaveLength(0);
    map.layers.set("boundary_state", { id: "boundary_state" });
    map.layers.set("watername_ocean", {
      id: "watername_ocean", type: "symbol", layout: { "text-field": "ocean" },
    });

    act(() => { map.emit("style.load"); });
    expect(map.getSource("zips")).toBeDefined();
    expect(performance.getEntriesByName("map:styleLoad")).toHaveLength(1);
    expect(map.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: "zips-fill" }), "boundary_state");
    expect(map.paintWrites).toHaveBeenCalledTimes(3);
    expect(map.paintWrites).toHaveBeenCalledWith("watername_ocean", "text-halo-width", 1);
    expect(map.paintWrites.mock.invocationCallOrder[2]).toBeLessThan(map.addLayer.mock.invocationCallOrder[0]);
    expect(onMapMove).toHaveBeenCalledOnce();
    act(() => { map.emit("load"); });
    expect(onMapMove).toHaveBeenCalledOnce();

    map.emit("sourcedata", { sourceId: "carto", isSourceLoaded: true });
    map.emit("sourcedata", { sourceId: "zips", isSourceLoaded: false });
    expect(onZipTilesLoaded).not.toHaveBeenCalled();
    map.emit("sourcedata", { sourceId: "zips", isSourceLoaded: true });
    expect(onZipTilesLoaded).toHaveBeenCalledOnce();
    expect(onMapMove).toHaveBeenCalledOnce();
    map.emit("idle");
    map.emit("idle");
    expect(performance.getEntriesByName("map:firstTiles")).toHaveLength(1);
  });

  it("replays the map data when the plain fallback style replaces an installed style", async () => {
    const onMapMove = vi.fn();
    const zip = "00501";
    const store = {
      hasMetricPack: (metric: string) => metric === "zhvi",
      n: 1, zips: [zip], anchors: () => ({ lng: [0], lat: [0] }), valueAt: () => 3,
      get: () => ({ zipCode: zip, zhvi: 100_000 }),
    } as unknown as ZipTable;
    render(<MapLibreMap {...selectionProps} onMapMove={onMapMove} store={store} selectedZip={zip} showLisa
      classSource={{ epoch: 1, zips: [zip], breaks: [], classOf: () => 2 }}
      metroHighlight={{ name: "Test metro", zips: [zip], bounds: null }} />);
    const map = mocks.MockMap.lastInstance!;
    map.getZoom.mockReturnValue(10);
    await act(async () => { vi.runAllTimers(); });
    await act(async () => { vi.runAllTimers(); });
    const sources = [...map.sources.keys()];
    const layers = [...map.layers.keys()];
    const paintWrapper = map.setPaintProperty;
    map.queryRenderedFeatures.mockReturnValue([{ properties: { ZCTA5CE20: zip } }]);
    await act(async () => {
      map.emit("mousemove", { point: {}, lngLat: {} });
      vi.runAllTimers();
    });
    expect(map.setFeatureState).toHaveBeenCalledWith(expect.objectContaining({ id: zip }), { hovered: true });
    map.setFeatureState.mockClear();
    for (const event of ["click", "mousemove", "mouseout", "moveend"]) expect(map.handlers[event]).toHaveLength(1);

    map.setStyle({ version: 8, sources: {}, layers: [] }, { diff: false });
    expect(map.getSource("zips")).toBeUndefined();
    await act(async () => { vi.runAllTimers(); });
    await act(async () => { vi.runAllTimers(); });
    expect([...map.sources.keys()]).toEqual(sources);
    expect([...map.layers.keys()]).toEqual(layers);
    for (const event of ["click", "mousemove", "mouseout", "moveend"]) expect(map.handlers[event]).toHaveLength(1);
    expect(onMapMove).toHaveBeenCalledOnce();
    expect(map.setPaintProperty).toBe(paintWrapper);
    expect(map.setFeatureState).toHaveBeenCalledWith(expect.objectContaining({ source: "zips", id: zip }), { k: 2 });
    for (const state of [{ highlighted: true }, { hovered: true }, { metro: true }, { k: 2 }]) {
      expect(map.setFeatureState).toHaveBeenCalledWith(expect.objectContaining({ source: "zips-hl", id: zip }), state);
    }
    expect(map.getSource("zip-labels")?.setData).toHaveBeenCalled();
    expect(map.getSource("zip-outliers")?.setData).toHaveBeenCalled();
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith("zip-outliers-dots", "visibility", "visible");
  });

  it("applies a selection after the map loads, moves it, and clears it without flying", async () => {
    const { rerender } = render(<MapLibreMap {...selectionProps} selectedZip="00501" />);
    await act(async () => { vi.runAllTimers(); });
    const map = mocks.MockMap.lastInstance!;
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "00501" }), { highlighted: true },
    );
    map.setFeatureState.mockClear();
    rerender(<MapLibreMap {...selectionProps} selectedZip="10001" searchZip="00501" />);
    expect(map.setFeatureState.mock.calls).toEqual([
      [expect.objectContaining({ id: "00501" }), { highlighted: false }],
      [expect.objectContaining({ id: "10001" }), { highlighted: true }],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Reset map to default view" }));
    expect(map.fitBounds).toHaveBeenCalled();
    expect(map.setFeatureState).toHaveBeenCalledTimes(2);
    rerender(<MapLibreMap {...selectionProps} />);
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "10001" }), { highlighted: false },
    );
    expect(map.flyTo).not.toHaveBeenCalled();
    expect(map.paintWrites).not.toHaveBeenCalled();
    expect(map.layers.get("zips-highlight")?.paint?.["line-color"]).toContain("#0086B3");
    expect(map.layers.get("zips-selection-halo")?.paint?.["line-color"]).toBe("#ffffff");
  });

  it("keeps every highlight flag off the source the classes are written to", async () => {
    // A feature-state layer on the class source is re-evaluated for every class write:
    // five of them made a metric switch take 3-4 s at 4x CPU (audit 2026-11-16, P0).
    render(<MapLibreMap {...selectionProps} />);
    await act(async () => { vi.runAllTimers(); });
    const map = mocks.MockMap.lastInstance!;
    const onClassSource = [...map.layers.values()].filter((l) => l.source === "zips");
    expect(onClassSource.map((l) => l.id).sort()).toEqual(["zips-border", "zips-fill"]);
    for (const layer of onClassSource) {
      const states = JSON.stringify(layer.paint).match(/"feature-state","([^"]+)"/g) ?? [];
      expect(states.every((s) => s.endsWith('"k"'))).toBe(true);
    }
  });

  it("flies again on a repeated search without changing the primary highlight", async () => {
    const store = {
      n: 0, anchors: () => ({ lng: [], lat: [] }),
      get: (zip: string) => ({ zipCode: zip, longitude: -75, latitude: 40 } as ZipData),
    } as unknown as ZipTable;
    const props = { ...selectionProps, store, selectedZip: "10001", searchZip: "00501", searchTrigger: 1 };
    const { rerender } = render(<MapLibreMap {...props} />);
    await act(async () => { vi.runAllTimers(); });
    const map = mocks.MockMap.lastInstance!;
    expect(map.flyTo).toHaveBeenCalledTimes(1);
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "10001" }), { highlighted: true },
    );
    rerender(<MapLibreMap {...props} searchTrigger={2} />);
    expect(map.flyTo).toHaveBeenCalledTimes(2);
    expect(map.setFeatureState).toHaveBeenCalledTimes(1);
  });

  it("outlines a searched metro through feature-state, fits it, and clears it", async () => {
    const bounds: [[number, number], [number, number]] = [[-106, 38], [-103, 40]];
    const { rerender } = render(
      <MapLibreMap {...selectionProps} metroHighlight={{ name: "Denver, CO", zips: ["80202", "80203"], bounds }} />,
    );
    await act(async () => { vi.runAllTimers(); });
    const map = mocks.MockMap.lastInstance!;
    expect(map.setFeatureState.mock.calls).toEqual([
      [expect.objectContaining({ id: "80202" }), { metro: true }],
      [expect.objectContaining({ id: "80203" }), { metro: true }],
    ]);
    expect(map.fitBounds).toHaveBeenLastCalledWith(bounds, expect.objectContaining({ duration: 1500 }));
    expect(map.layers.get("zips-metro-mask")?.paint?.["fill-color"]).toEqual(map.layers.get("zips-fill")?.paint?.["fill-color"]);
    expect(map.setFeatureState.mock.calls.every(([t]) => t.source === "zips-hl")).toBe(true);
    map.setFeatureState.mockClear();
    rerender(<MapLibreMap {...selectionProps} metroHighlight={null} />);
    expect(map.setFeatureState.mock.calls).toEqual([
      [expect.objectContaining({ id: "80202" }), { metro: false }],
      [expect.objectContaining({ id: "80203" }), { metro: false }],
    ]);
    expect(map.paintWrites).not.toHaveBeenCalled();
  });

  it("restores navigated views without rebuilding the map", async () => {
    const { rerender } = render(<MapLibreMap {...selectionProps} />);
    await act(async () => { vi.runAllTimers(); });
    const map = mocks.MockMap.lastInstance!;
    rerender(<MapLibreMap {...selectionProps} navigationView={{ lat: 40, lng: -75, zoom: 8 }} />);
    expect(map.jumpTo).toHaveBeenLastCalledWith({ center: [-75, 40], zoom: 8 });
    rerender(<MapLibreMap {...selectionProps} navigationView={{ zoom: 6 }} />);
    expect(map.fitBounds).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ duration: 0 }), { reset: true });
    expect(map.jumpTo).toHaveBeenLastCalledWith({ zoom: 6 });
    rerender(<MapLibreMap {...selectionProps} navigationView={{}} />);
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
    expect(mocks.MockMap.lastInstance).toBe(map);
  });

  it("removes roads before the basemap loads, without waiting for ZIP data", () => {
    mocks.MockMap.autoStyleLoad = false;
    renderMap();
    expect(mocks.MockMap.lastInstance?.options.style).toBeUndefined();
    const [url, options] = mocks.mockSetStyle.mock.calls[0] ?? [];
    expect(url).toContain("positron-gl-style");
    expect(options?.transformStyle).toBeTypeOf("function");
    const style = options.transformStyle(undefined, {
      version: 8, sources: {}, layers: [
        { id: "background", type: "background" },
        { id: "road_mot_fill_noramp", type: "line", source: "carto", "source-layer": "roads", minzoom: 12 },
        { id: "road_path_areas", type: "line", source: "carto", "source-layer": "landuse" },
        { id: "boundary_state", type: "line", source: "carto", "source-layer": "boundary" },
      ],
    });
    expect(style.layers.map((layer: { id: string }) => layer.id)).toEqual(["background", "boundary_state"]);
  });

  it("suppresses non-fatal decoding errors", async () => {
    render(
      <MapLibreMap
        selectedMetric="zhvi"
        onZipSelect={() => undefined}
        store={null}
        isLoading={false}
        classSource={null}
        onMapMove={() => undefined}
      />
    );

    await act(async () => {
      vi.runAllTimers();
    });

    const mod = maplibregl as unknown as MockMapLibreModule;
    const lastMapInstance = mod.__getLastMap();
    await act(async () => {
      lastMapInstance?.emit("error", { error: { message: "decoding failed" } });
    });

    expect(mocks.mockSetStyle.mock.calls.filter(([style]) => isFallback(style))).toHaveLength(0);
  });

  it.each(["Failed to fetch", "decoding failed"])("explains failed ZIP geometry: %s", async (message) => {
    renderMap();
    await act(async () => { vi.runAllTimers(); });
    await act(async () => {
      mocks.MockMap.lastInstance?.emit("error", { sourceId: "zips", error: { message } });
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/ZIP shapes/i);
    expect(screen.getByRole("button", { name: "Retry map" })).toBeVisible();
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => { vi.runAllTimers(); });
    expect(screen.getByRole("alert")).toHaveTextContent(/ZIP shapes/i);
  });

  it("keeps housing usable when a background tile fails", async () => {
    renderMap();
    await act(async () => { vi.runAllTimers(); });
    await act(async () => {
      mocks.MockMap.lastInstance?.emit("error", { sourceId: "carto", error: { message: "Failed to fetch" } });
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset map to default view" })).toBeVisible();
  });

  it("keeps the housing layer visible when an individual ZIP tile fails", async () => {
    renderMap();
    await act(async () => { vi.runAllTimers(); });
    await act(async () => {
      mocks.MockMap.lastInstance?.emit("error", { sourceId: "zips", tile: {}, error: { message: "Failed to fetch" } });
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("suppresses recoverable context-loss errors", async () => {
    render(
      <MapLibreMap
        selectedMetric="zhvi"
        onZipSelect={() => undefined}
        store={null}
        isLoading={false}
        classSource={null}
        onMapMove={() => undefined}
      />
    );

    await act(async () => {
      vi.runAllTimers();
    });

    const mod = maplibregl as unknown as MockMapLibreModule;
    const lastMapInstance = mod.__getLastMap();
    await act(async () => {
      lastMapInstance?.emit("error", { error: { message: "WebGL context lost." } });
      vi.runAllTimers();
    });

    expect(mod.__getMockResize()).toHaveBeenCalled();
    expect(mod.__getMockTriggerRepaint()).toHaveBeenCalled();
    expect(mocks.mockSetStyle.mock.calls.filter(([style]) => isFallback(style))).toHaveLength(0);
  });

  const renderMap = () => render(
    <MapLibreMap
      selectedMetric="zhvi"
      onZipSelect={() => undefined}
      store={null}
      isLoading={false}
      classSource={null}
      onMapMove={() => undefined}
    />
  );
  const isFallback = (style: unknown) =>
    (style as { sources?: object }).sources !== undefined &&
    Object.keys((style as { sources: object }).sources).length === 0;

  it("draws without the basemap when its style fails to load", async () => {
    mocks.MockMap.autoStyleLoad = false;
    renderMap();
    await act(async () => {
      mocks.MockMap.lastInstance?.emit("error", { error: { message: "Failed to fetch" } });
      vi.runAllTimers();
    });
    expect(mocks.mockSetStyle).toHaveBeenCalledTimes(2);
    expect(isFallback(mocks.mockSetStyle.mock.calls[1][0])).toBe(true);
    expect(mocks.MockMap.lastInstance?.getLayer("zips-fill")).toBeDefined();
  });

  it("draws without the basemap when its style never arrives", async () => {
    mocks.MockMap.autoStyleLoad = false;
    renderMap();
    await act(async () => { vi.advanceTimersByTime(9_000); });
    expect(mocks.mockSetStyle.mock.calls.filter(([style]) => isFallback(style))).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(2_000); });
    expect(mocks.mockSetStyle).toHaveBeenCalledTimes(2);
    expect(isFallback(mocks.mockSetStyle.mock.calls[1][0])).toBe(true);
  });

  it("keeps the basemap when its style arrived but the first tiles are slow", async () => {
    // `load` also waits for the first ZIP tiles. A cold dev server or a slow connection
    // passes 10 s with a working basemap, and falling back then blanked the background.
    mocks.MockMap.autoStyleLoad = false;
    renderMap();
    await act(async () => { mocks.MockMap.lastInstance?.emit("style.load"); });
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(mocks.mockSetStyle.mock.calls.filter(([style]) => isFallback(style))).toHaveLength(0);
  });

  it("keeps the basemap once it has loaded", async () => {
    renderMap();
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(mocks.mockSetStyle.mock.calls.filter(([style]) => isFallback(style))).toHaveLength(0);
  });
});
