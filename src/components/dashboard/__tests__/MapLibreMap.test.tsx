import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, fireEvent, screen } from "@testing-library/react";
import { MapLibreMap } from "../MapLibreMap";
import type { ZipTable } from "@/lib/zip-table";
import { makeZip } from "@/test/zip-data";
import { FakeMap, mockMapContainer } from "@/test/fake-map";
import type { ComponentProps } from "react";

vi.mock("maplibre-gl", async () => {
  const { FakeMap, FakePopup } = await import("@/test/fake-map");
  return {
    Map: FakeMap,
    Popup: FakePopup,
    AttributionControl: class {},
    NavigationControl: class {
      onAdd() {
        return document.createElement("div");
      }
      onRemove() {}
    },
    setWorkerUrl: vi.fn(),
    addProtocol: vi.fn(),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  FakeMap.autoStyleLoad = true;
  mockMapContainer();
});

describe("MapLibreMap", () => {
  const selectionProps = {
    selectedMetric: "zhvi", onZipSelect: vi.fn(), store: null,
    isLoading: false, classSource: null, onMapMove: vi.fn(),
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  type Props = Partial<ComponentProps<typeof MapLibreMap>>;

  function renderMap(props: Props = {}) {
    const { rerender } = render(<MapLibreMap {...selectionProps} {...props} />);
    return { map: FakeMap.lastInstance, update: (next: Props = {}) => rerender(
      <MapLibreMap {...selectionProps} {...next} />,
    ) };
  }

  async function ready(props?: Props) {
    const view = renderMap(props);
    await flush();
    return view;
  }

  async function flush() {
    await act(async () => { vi.runAllTimers(); });
  }

  async function emit(event: string, payload?: unknown) {
    await act(async () => { FakeMap.lastInstance.emit(event, payload); });
  }

  const fallbacks = () => FakeMap.lastInstance.setStyle.mock.calls.filter(([style]) =>
    typeof style === "object" && style !== null && "sources" in style &&
    Object.keys(style.sources as object).length === 0,
  );

  it("installs ZIP layers at style load, adjusts only basemap labels, and reports the initial view once", () => {
    vi.useRealTimers();
    FakeMap.autoStyleLoad = false;
    performance.clearMarks("map:styleLoad");
    performance.clearMarks("map:firstTiles");
    const onMapMove = vi.fn();
    const onZipTilesLoaded = vi.fn();
    renderMap({ onMapMove, onZipTilesLoaded });
    const map = FakeMap.lastInstance;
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

  it.each([
    ["the plain fallback style replaces an installed style", true],
    ["the style returns after a lost graphics context", false],
  ])("replays the map data when %s", async (_, replaced) => {
    const onMapMove = vi.fn();
    const zip = "00501";
    const store = {
      hasMetricPack: (metric: string) => metric === "zhvi",
      n: 1, zips: [zip], anchors: () => ({ lng: [0], lat: [0] }), valueAt: () => 3,
      get: () => makeZip({ zipCode: zip, zhvi: 100_000 }),
    } as unknown as ZipTable;
    renderMap({
      onMapMove, store, selectedZip: zip, showLisa: true,
      classSource: { epoch: 1, zips: [zip], breaks: [], classOf: () => 2 },
      metroHighlight: { name: "Test metro", zips: [zip], bounds: null },
    });
    const map = FakeMap.lastInstance;
    map.getZoom.mockReturnValue(10);
    await flush();
    await flush();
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
    const events = ["click", "mousemove", "mouseout", "moveend"];
    const listenerCounts = () => events.map(event => map.handlers.get(event)?.size);
    expect(listenerCounts()).toEqual([1, 1, 1, 1]);

    if (replaced) {
      map.setStyle({ version: 8, sources: {}, layers: [] }, { diff: false });
      expect(map.getSource("zips")).toBeUndefined();
    } else await emit("style.load");
    await flush();
    await flush();
    expect([...map.sources.keys()]).toEqual(sources);
    expect([...map.layers.keys()]).toEqual(layers);
    expect(listenerCounts()).toEqual([1, 1, 1, 1]);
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
    const { map, update } = await ready({ selectedZip: "00501" });
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "00501" }), { highlighted: true },
    );
    map.setFeatureState.mockClear();
    update({ selectedZip: "10001", searchZip: "00501" });
    expect(map.setFeatureState.mock.calls).toEqual([
      [expect.objectContaining({ id: "00501" }), { highlighted: false }],
      [expect.objectContaining({ id: "10001" }), { highlighted: true }],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Reset map to default view" }));
    expect(map.fitBounds).toHaveBeenCalled();
    expect(map.setFeatureState).toHaveBeenCalledTimes(2);
    update();
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "10001" }), { highlighted: false },
    );
    expect(map.flyTo).not.toHaveBeenCalled();
    expect(map.paintWrites).not.toHaveBeenCalled();
    expect(map.layers.get("zips-highlight")?.paint?.["line-color"]).toContain("#0086B3");
    expect(map.layers.get("zips-selection-halo")?.paint?.["line-color"]).toBe("#ffffff");
  });

  it("outlines the compared ZIP in its own color", async () => {
    const { map, update } = await ready({ selectedZip: "00501", comparedZip: "10001" });
    expect(map.setFeatureState.mock.calls).toEqual([
      [expect.objectContaining({ id: "00501" }), { highlighted: true }],
      [expect.objectContaining({ id: "10001" }), { compared: true }],
    ]);
    update({ selectedZip: "00501" });
    expect(map.setFeatureState).toHaveBeenCalledWith(expect.objectContaining({ id: "10001" }), { compared: false });
    expect(map.layers.get("zips-highlight")?.paint?.["line-color"]).toContain("#D9480F");
  });

  const located = {
    n: 0, anchors: () => ({ lng: [], lat: [] }),
    get: (zip: string) => makeZip({ zipCode: zip, longitude: -75, latitude: 40 }),
  } as unknown as ZipTable;

  it.each([["behind the sheet", 500, 1], ["in the clear", 150, 0]])(
    "moves the map on a phone only for a ZIP %s", async (_, y, moves) => {
      const { map, update } = await ready({ store: located });
      map.project.mockReturnValue({ x: 0, y });
      update({ store: located, selectedZip: "19104", sheetOpen: true });
      expect(map.easeTo).toHaveBeenCalledTimes(moves);
      // The fake container is 600 px tall and the sheet takes 48% of it.
      if (moves) expect(map.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [-75, 40], offset: [0, -144] }));
    });

  it("opens a ZIP clicked before the details load once they do", async () => {
    const onZipSelect = vi.fn();
    const { map, update } = await ready({ onZipSelect });
    map.queryRenderedFeatures.mockReturnValue([{ properties: { ZCTA5CE20: "19104" } }]);
    await emit("click", { point: { x: 0, y: 0 } });
    expect(onZipSelect).not.toHaveBeenCalled();
    update({ onZipSelect, store: located });
    expect(onZipSelect.mock.calls).toEqual([[expect.objectContaining({ zipCode: "19104" })]]);
  });

  it("reports the first colored render, not the last", async () => {
    window.dataLayer = [];
    const { map } = await ready({ classSource: { epoch: 1, zips: ["00501"], breaks: [], classOf: () => 2 } });
    await flush();
    map.isSourceLoaded.mockReturnValue(false);
    await emit("sourcedata", { sourceId: "zips", tile: { state: "loaded" } });
    await emit("render");
    expect(window.dataLayer).toContainEqual(expect.objectContaining({ event: "map_first_colour", metric: "zhvi" }));
  });

  it("keeps every highlight flag off the source the classes are written to", async () => {
    const { map } = await ready();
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
      get: (zip: string) => makeZip({ zipCode: zip, longitude: -75, latitude: 40 }),
    } as unknown as ZipTable;
    const props = { ...selectionProps, store, selectedZip: "10001", searchZip: "00501", searchTrigger: 1 };
    const { map, update } = await ready(props);
    expect(map.flyTo).toHaveBeenCalledTimes(1);
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "10001" }), { highlighted: true },
    );
    update({ ...props, searchTrigger: 2 });
    expect(map.flyTo).toHaveBeenCalledTimes(2);
    expect(map.setFeatureState).toHaveBeenCalledTimes(1);
  });

  it("outlines a searched metro through feature-state, fits it, and clears it", async () => {
    const bounds: [[number, number], [number, number]] = [[-106, 38], [-103, 40]];
    const { map, update } = await ready({
      metroHighlight: { name: "Denver, CO", zips: ["80202", "80203"], bounds },
    });
    expect(map.setFeatureState.mock.calls).toEqual([
      [expect.objectContaining({ id: "80202" }), { metro: true }],
      [expect.objectContaining({ id: "80203" }), { metro: true }],
    ]);
    expect(map.fitBounds).toHaveBeenLastCalledWith(bounds, expect.objectContaining({ duration: 1500 }));
    expect(map.layers.get("zips-metro-mask")?.paint?.["fill-color"])
      .toEqual(map.layers.get("zips-fill")?.paint?.["fill-color"]);
    expect(map.setFeatureState.mock.calls.every(([t]) => t.source === "zips-hl")).toBe(true);
    map.setFeatureState.mockClear();
    update({ metroHighlight: null });
    expect(map.setFeatureState.mock.calls).toEqual([
      [expect.objectContaining({ id: "80202" }), { metro: false }],
      [expect.objectContaining({ id: "80203" }), { metro: false }],
    ]);
    expect(map.paintWrites).not.toHaveBeenCalled();
  });

  it("restores navigated views without rebuilding the map", async () => {
    const { map, update } = await ready();
    update({ navigationView: { lat: 40, lng: -75, zoom: 8 } });
    expect(map.jumpTo).toHaveBeenLastCalledWith({ center: [-75, 40], zoom: 8 });
    update({ navigationView: { zoom: 6 } });
    expect(map.fitBounds).toHaveBeenCalledWith(
      expect.any(Array), expect.objectContaining({ duration: 0 }), { reset: true },
    );
    expect(map.jumpTo).toHaveBeenLastCalledWith({ zoom: 6 });
    update({ navigationView: {} });
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
    expect(FakeMap.lastInstance).toBe(map);
  });

  it("removes roads before the basemap loads, without waiting for ZIP data", () => {
    FakeMap.autoStyleLoad = false;
    renderMap();
    expect(FakeMap.lastInstance?.options.style).toBeUndefined();
    const [url, options] = FakeMap.lastInstance.setStyle.mock.calls[0] as [
      string, { transformStyle: typeof import("@/lib/basemap").withoutTransportation },
    ];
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

  it.each(["decoding failed", "WebGL context lost."])("recovers from %s", async message => {
    await ready();
    await emit("error", { error: { message } });
    await flush();
    expect(FakeMap.lastInstance.resize).toHaveBeenCalled();
    expect(FakeMap.lastInstance.triggerRepaint).toHaveBeenCalled();
    expect(fallbacks()).toHaveLength(0);
  });

  it.each(["Failed to fetch", "decoding failed"])("explains failed ZIP geometry: %s", async message => {
    await ready();
    await emit("error", { sourceId: "zips", error: { message } });
    expect(screen.getByRole("alert")).toHaveTextContent(/ZIP shapes/i);
    expect(screen.getByRole("button", { name: "Retry map" })).toBeVisible();
    fireEvent(document, new Event("visibilitychange"));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(/ZIP shapes/i);
  });

  it.each([
    { sourceId: "carto" },
    { sourceId: "zips", tile: {} },
  ])("keeps housing usable after a tile failure on $sourceId", async source => {
    await ready();
    await emit("error", { ...source, error: { message: "Failed to fetch" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset map to default view" })).toBeVisible();
  });

  it.each(["error", "timeout"])("draws without the basemap after a style %s", async failure => {
    FakeMap.autoStyleLoad = false;
    renderMap();
    if (failure === "timeout") {
      await act(async () => { vi.advanceTimersByTime(9_000); });
      expect(fallbacks()).toHaveLength(0);
      await act(async () => { vi.advanceTimersByTime(2_000); });
    } else {
      await emit("error", { error: { message: "Failed to fetch" } });
      await flush();
    }
    expect(FakeMap.lastInstance.setStyle).toHaveBeenCalledTimes(2);
    expect(fallbacks()).toHaveLength(1);
    expect(FakeMap.lastInstance.getLayer("zips-fill")).toBeDefined();
  });

  it.each([false, true])("keeps the basemap once its style arrives (automatic: %s)", async automatic => {
    FakeMap.autoStyleLoad = automatic;
    renderMap();
    // Style load must cancel the timeout even when the first ZIP tiles are still pending.
    if (!automatic) await emit("style.load");
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(fallbacks()).toHaveLength(0);
  });
});
