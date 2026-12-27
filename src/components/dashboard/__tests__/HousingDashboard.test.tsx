import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { makeZip } from "@/test/zip-data";
import type { ComponentProps } from "react";
import { SearchBox } from "../SearchBox";
import { transposeSnapshot } from "@/lib/snapshot";
import type { SnapshotReadyResponse } from "@/workers/worker-types";
import { makeSnapshotPacks, snapshot as payload } from "@/test/packed-snapshot";

const m = vi.hoisted(() => ({
  boot: vi.fn(),
  bootManifest: vi.fn(),
  fetchManifest: vi.fn(),
  fetchPaint: vi.fn(),
  toast: vi.fn(),
  processData: vi.fn(),
  isMobile: false,
}));

vi.mock("@/lib/manifest", () => ({
  boot: m.boot,
  fetchManifest: m.fetchManifest,
  fetchPaint: m.fetchPaint,
  prefetchPaints: vi.fn(),
  bootManifest: m.bootManifest,
  outlierCount: () => null,
}));
vi.mock("@/lib/paint-table", () => ({
  PaintTable: { from: (_buf: ArrayBuffer, metric: string) => ({ metric, zips: () => [] }) },
}));
vi.mock("@/lib/class-source", () => ({
  PaintTableSource: class { epoch = 0; breaks = null; zips = []; },
  ViewportClassSource: class { viewport = true; },
  visibleZipRows: () => new Int32Array([0]),
}));
vi.mock("@/hooks/useDataWorker", () => ({
  useDataWorker: () => ({ processData: m.processData, isLoading: false, progress: null }),
}));
vi.mock("@/hooks/use-toast", () => ({ toast: m.toast }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => m.isMobile }));
vi.mock("../MapLibreMap", () => ({
  MapLibreMap: ({
    classSource, onMapMove, selectedZip, comparedZip, initialBounds, searchZip, searchTrigger, onZipSelect,
    navigationView, onFullColour, onMapClick, store,
  }: ComponentProps<typeof import("../MapLibreMap").MapLibreMap>) => (
    <div data-testid="map" data-painted={classSource ? "yes" : "no"}
      data-hover-ready={!!store} data-viewport={!!(classSource as { viewport?: boolean } | null)?.viewport}
      data-selected={selectedZip ?? ""} data-compared={comparedZip ?? ""} data-bounds={JSON.stringify(initialBounds)} data-search={searchZip} data-trigger={searchTrigger}
      data-navigation={JSON.stringify(navigationView)}>
      <button onClick={onFullColour}>full colour</button>
      <button onClick={onMapClick}>click map</button>
      {["00501", "10001", "90210"].map(zip => (
        <button key={zip} onClick={() => onZipSelect(makeZip({ zipCode: zip }))}>map {zip}</button>
      ))}
      {[
        { name: "pan map", view: { lat: 40, lng: -75, zoom: 8 }, reset: false },
        { name: "reset view", view: { lat: 39.8, lng: -98.6, zoom: 3 }, reset: true },
      ].map(({ name, view, reset }) => (
        <button key={name}
          onClick={() => onMapMove(() => [], {} as Parameters<typeof onMapMove>[1], view, reset)}>
          {name}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../TopBar", () => ({
  TopBar: ({
    selectedMetric, onMetricChange, onSearch, onSearchSubmit, store, children,
  }: ComponentProps<typeof import("../TopBar").TopBar>) => (
    <div>
      <span data-testid="metric">{selectedMetric}</span>
      <button onClick={() => onMetricChange("median_sale_price")}>switch</button>
      <SearchBox onSearch={onSearch} onSearchSubmit={onSearchSubmit} store={store} />
      {children}
    </div>
  ),
}));
vi.mock("../Legend", () => ({
  Legend: ({ onAutoScaleChange }: ComponentProps<typeof import("../Legend").Legend>) =>
    <button onClick={() => onAutoScaleChange!(true)}>auto-scale</button>,
}));
vi.mock("../Sidebar", () => ({
  Sidebar: ({
    isOpen, zipData, compareZip, mode, onClose, onModeChange,
  }: ComponentProps<typeof import("../Sidebar").Sidebar>) => isOpen && zipData ? (
    <div data-testid="details" data-mode={mode} data-compare={compareZip?.zipCode ?? ""}>
      {zipData.zipCode}
      <button onClick={onClose}>close details</button>
      <button onClick={() => onModeChange(mode === "detail" ? "compare" : "detail")}>toggle compare</button>
    </div>
  ) : null,
}));
vi.mock("../MobileBottomSheet", () => ({
  MobileBottomSheet: ({
    isOpen, onClose, children,
  }: ComponentProps<typeof import("../MobileBottomSheet").MobileBottomSheet>) =>
    isOpen ? <div>{children}<button onClick={onClose}>dismiss sheet</button></div> : null,
}));
vi.mock("@/components/MapExport", () => ({
  MapExport: ({ store, onOpen }: ComponentProps<typeof import("@/components/MapExport").MapExport>) =>
    <button onClick={onOpen} data-complete={!!store}>export</button>,
}));

const manifest = (generated_utc: string) => ({
  generated_utc, classes: 14, noise: { rankable_zips: 1, reporting_zips: 1, rankable_n_implied: 1 },
  redfin: { period_end: "2026-08-31", period_begin: "2026-06-01" },
  zhvi: { period_end: "2026-08-31" }, assets: { snapshot: "zip-data.json" },
});
const release = payload.release_id;
const versioned = { ...manifest("live"), release_id: release, assets: { snapshot: `releases/${release}/zip-data.json` } };

const priorityPacks = ["pack-core.json", "pack-zhvi.json"];

const paintBytes = new ArrayBuffer(1);

function Where() {
  const navigate = useNavigate();
  return <><span data-testid="where">{useLocation().search}</span>
    <button onClick={() => navigate('/?metric=homes_sold&zip=90210&lat=34&lng=-118&zoom=9')}>shared navigation</button>
    <button onClick={() => navigate(-1)}>back</button>
    <button onClick={() => navigate(1)}>forward</button>
  </>;
}

async function mount(search = "", visible = true) {
  window.history.replaceState(null, "", `/${search}`);
  vi.resetModules();
  const { HousingDashboard } = await import("../HousingDashboard");
  const { MapPresence } = await import("@/lib/map-presence");
  return render(<MemoryRouter initialEntries={[`/${search}`]}>
    <MapPresence.Provider value={{ visible, alive: true }}><HousingDashboard /></MapPresence.Provider><Where />
  </MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.isMobile = false;
  m.bootManifest.mockReturnValue(undefined);
  m.processData.mockImplementation(() => new Promise(() => {}));
  m.boot.mockResolvedValue({ manifest: manifest("live"), paint: paintBytes, metric: "zhvi" });
});
afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

const legacySnapshot = {
  header: { built_utc: "live", f: [], z: ["00501", "10001", "90210"], dicts: {}, scales: {} },
  buffers: {},
};

function search(zip: string) {
  fireEvent.change(screen.getByRole("combobox", { name: /^Search by ZIP/ }), { target: { value: zip } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
}

const map = () => screen.getByTestId("map");
const details = () => screen.getByTestId("details");
const metric = () => screen.getByTestId("metric");
const address = () => screen.getByTestId("where").textContent!;
const click = (name: string) => fireEvent.click(screen.getByText(name));
const clickZip = (zip: string) => click(`map ${zip}`);
const press = async (name: string) => act(async () => { click(name); });

async function mountPainted() {
  await mount();
  await waitFor(() => expect(map().dataset.painted).toBe("yes"));
}

function mountWithSnapshot(search = "") {
  m.processData.mockResolvedValue(legacySnapshot);
  return mount(search);
}

function expectSelection(zip: string) {
  expect(map().dataset.selected).toBe(zip);
  expect(details()).toHaveTextContent(zip);
  expect(new URLSearchParams(address()).get("zip")).toBe(zip);
}

async function showSnapshot(search?: string) {
  await mountWithSnapshot(search);
  await press("full colour");
}

function expectClosedDetails() {
  expect(screen.queryByTestId("details")).toBeNull();
  expect(map().dataset.selected).toBe("");
}

describe("HousingDashboard", () => {
  describe("snapshot packs", () => {
    const packs = makeSnapshotPacks();
    const resolvers = new Map<string, (value: SnapshotReadyResponse) => void>();
    beforeEach(() => {
      resolvers.clear();
      m.boot.mockResolvedValue({ manifest: versioned, paint: paintBytes, metric: "zhvi" });
      m.processData.mockImplementation(({ data }: { data: { url: string } }) =>
        new Promise(resolve => resolvers.set(data.url.split("/").at(-1)!, resolve)));
    });

    async function finish(name: string, releaseId = release!) {
      const pack = name === "zip-data.json" ? payload : packs[name];
      const filename = name === "zip-data.json" ? name : `pack-${name}.json`;
      await act(async () => {
        const response = transposeSnapshot({ ...pack, release_id: releaseId });
        resolvers.get(filename)!({ ...response, bytes: 0 });
      });
    }

    it("waits for all colour, then starts the two priority packs and waits for both before loading the rest", async () => {
      await mountPainted();
      expect(resolvers.size).toBe(0);
      click("full colour");
      expect([...resolvers.keys()]).toEqual(priorityPacks);
      await finish("zhvi");
      expect(resolvers.size).toBe(2);
      expect(map().dataset.hoverReady).toBe("false");
      await finish("core");
      expect(resolvers.size).toBe(10);
      expect(map().dataset.hoverReady).toBe("true");
      expect(screen.getByText("export")).toHaveAttribute("data-complete", "false");
      for (const name of ["median_sale_price", "median_ppsf", "homes_sold", "active_listings",
        "median_dom", "sold_above_list", "months_of_supply", "detail"]) await finish(name);
      expect(screen.getByText("export")).toHaveAttribute("data-complete", "true");
    });

    it.each([false, true])("defers auto-scale until its pack arrives (hover ready=%s)", async ready => {
      m.fetchPaint.mockResolvedValue(paintBytes);
      await mountPainted();
      if (ready) {
        click("pan map");
        click("auto-scale");
        await finish("core");
        await finish("zhvi");
        expect(map().dataset.viewport).toBe("true");
      }
      await press("switch");
      if (ready) {
        expect(map().dataset.hoverReady).toBe("true");
      } else {
        expect([...resolvers.keys()]).toEqual(["pack-median_sale_price.json"]);
        click("click map");
        click("pan map");
        click("auto-scale");
        await finish("core");
      }
      expect(map().dataset.viewport).toBe("false");
      await finish("median_sale_price");
      expect(map().dataset.viewport).toBe("true");
    });

    it("loads from a ZIP link while the first paint is still pending and falls back on a conflicting pack", async () => {
      m.boot.mockReturnValue(new Promise(() => {}));
      m.bootManifest.mockResolvedValue(versioned);
      await mount("?zip=00601");
      expect(map().dataset.painted).toBe("no");
      await waitFor(() => expect([...resolvers.keys()]).toEqual(priorityPacks));
      await finish("zhvi", "b".repeat(64));
      expect(resolvers.has("zip-data.json")).toBe(true);
      await finish("core");
      expect(map().dataset.hoverReady).toBe("false");
      await finish("zip-data.json");
      expectSelection("00601");
      expect(screen.getByText("export")).toHaveAttribute("data-complete", "true");
    });

    it.each([
      ["export", () => click("export")],
      ["map click", () => click("click map")],
      ["auto-scale", () => click("auto-scale")],
      ["metro search", () => search("Phoenix")],
      ["ZIP search", () => search("00601")],
    ])("starts priority packs on %s", async (_name, interact) => {
      await mountPainted();
      interact();
      expect([...resolvers.keys()]).toEqual(priorityPacks);
    });

    it("starts priority packs after the safety timer when paint stalls", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
      await mount();
      await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
      expect(resolvers.size).toBe(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect([...resolvers.keys()]).toEqual(priorityPacks);
    });

    it("keeps a hidden map from starting packs while methodology is shown", async () => {
      await mount("?zip=00601", false);
      click("full colour");
      expect(resolvers.size).toBe(0);
    });
  });

  it("synchronizes metric and selection on navigation, Back and Forward, cancelling an old pan", async () => {
    m.fetchPaint.mockResolvedValue(paintBytes);
    await mountWithSnapshot("?metric=zhvi&zip=00501");
    await waitFor(() => expectSelection("00501"));
    clickZip("00501");
    vi.useFakeTimers();
    click("pan map");
    await press("shared navigation");
    expectSelection("90210");
    expect(metric()).toHaveTextContent("homes_sold");
    expect(JSON.parse(map().dataset.navigation!)).toEqual({ lat: 34, lng: -118, zoom: 9 });
    expect(map().dataset.search).toBe("");
    act(() => vi.advanceTimersByTime(600));
    expect(address()).toContain("lat=34&lng=-118&zoom=9");
    await press("back");
    expectSelection("00501");
    expect(metric()).toHaveTextContent("zhvi");
    expect(JSON.parse(map().dataset.navigation!)).toEqual({});
    await press("forward");
    expectSelection("90210");
    expect(metric()).toHaveTextContent("homes_sold");
  });

  it("moves the highlight from the searched ZIP to the clicked detail ZIP", async () => {
    await showSnapshot();
    search("501");
    expectSelection("00501");
    clickZip("10001");
    expectSelection("10001");
    expect(map().dataset.search).toBe("00501");
    search("99999");
    expectSelection("10001");
    expect(m.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "No data for ZIP 99999" }));
  });

  it("keeps the primary ZIP selected when searching or clicking in compare mode", async () => {
    await showSnapshot();
    search("10001");
    click("toggle compare");
    for (const [choose, zip] of [[search, "90210"], [clickZip, "00501"]] as const) {
      choose(zip);
      expectSelection("10001");
      expect(details().dataset.compare).toBe(zip);
      expect(map().dataset.compared).toBe(zip);
      expect(new URLSearchParams(address()).get("compare")).toBe(zip);
    }
    click("toggle compare");
    expectSelection("10001");
    expect(map().dataset.compared).toBe("");
    expect(address()).not.toContain("compare=");
  });

  it("opens a shared comparison, and drops a second ZIP it cannot find", async () => {
    await mountWithSnapshot("?zip=10001&compare=90210");
    await waitFor(() => expectSelection("10001"));
    expect(details().dataset).toMatchObject({ mode: "compare", compare: "90210" });
    expect(map().dataset.compared).toBe("90210");
    click("close details");
    expect(address()).toBe("");
  });

  it.each(["99999", "1e4"])("opens the first ZIP alone when the second is %s", async other => {
    await mountWithSnapshot(`?zip=10001&compare=${other}`);
    await waitFor(() => expectSelection("10001"));
    expect(details().dataset.mode).toBe("detail");
    expect(address()).toBe("?zip=10001");
  });

  it("fits the area a landing page names until the map is moved", async () => {
    await showSnapshot("?metric=zhvi&bounds=-105.5,39.2,-104,40.1");
    expect(JSON.parse(map().dataset.bounds!)).toEqual([[-105.5, 39.2], [-104, 40.1]]);
    clickZip("10001");
    expect(address()).toContain("bounds=");
    vi.useFakeTimers();
    click("pan map");
    act(() => vi.advanceTimersByTime(600));
    expect(address()).toBe("?metric=zhvi&zip=10001&lat=40&lng=-75&zoom=8");
  });

  it.each([false, true])("clears selection on close and cannot restore it through a delayed pan (mobile=%s)", async mobile => {
    m.isMobile = mobile;
    m.fetchPaint.mockResolvedValue(paintBytes);
    await showSnapshot("?metric=zhvi&keep=1");
    search("00501");
    click("toggle compare");
    clickZip("90210");
    vi.useFakeTimers();
    click("pan map");
    click(mobile ? "dismiss sheet" : "close details");
    expectClosedDetails();
    expect(map().dataset.search).toBe("");
    act(() => vi.advanceTimersByTime(600));
    const params = new URLSearchParams(address());
    expect(params.has("zip")).toBe(false);
    expect(params.get("lat")).toBe("40");
    expect(params.get("keep")).toBe("1");
    await press("switch");
    expect(address()).not.toContain("zip=");
    clickZip("10001");
    expectSelection("10001");
    expect(details().dataset.mode).toBe("detail");
    expect(details().dataset.compare).toBe("");
  });

  it("restores a shared ZIP once details arrive and can search that same ZIP again", async () => {
    let resolve!: (value: typeof legacySnapshot) => void;
    m.processData.mockReturnValue(new Promise(r => { resolve = r; }));
    await mount("?zip=00501&metric=zhvi");
    await waitFor(() => expect(m.processData).toHaveBeenCalled());
    expect(map().dataset.selected).toBe("");
    await act(async () => { resolve(legacySnapshot); });
    expectSelection("00501");
    const trigger = Number(map().dataset.trigger);
    search("00501");
    expect(Number(map().dataset.trigger)).toBeGreaterThan(trigger);
    click("close details");
    search("00501");
    expectSelection("00501");
  });

  it.each(["99999", "1e4", "not-a-zip"])("clears an unavailable or malformed shared ZIP: %s", async zip => {
    await mountWithSnapshot(`?zip=${zip}&metric=zhvi`);
    await waitFor(() => expect(address()).toBe("?metric=zhvi"));
    expectClosedDetails();
  });

  it("runs a search made before the details load once they do", async () => {
    let resolve!: (value: typeof legacySnapshot) => void;
    m.processData.mockReturnValue(new Promise(r => { resolve = r; }));
    await mount("?metric=zhvi");
    search("00501");
    expect(address()).toBe("?metric=zhvi");
    await waitFor(() => expect(m.processData).toHaveBeenCalled());
    await act(async () => { resolve(legacySnapshot); });
    expectSelection("00501");
    expect(map().dataset.search).toBe("00501");
    expect(m.toast).not.toHaveBeenCalled();
  });

  it("does not reopen a closed ZIP when the dashboard remounts without that URL parameter", async () => {
    const view = await mountWithSnapshot("?zip=00501&metric=zhvi");
    await waitFor(() => expectSelection("00501"));
    click("close details");
    view.unmount();
    window.history.replaceState(null, "", "/?metric=zhvi");
    const { HousingDashboard } = await import("../HousingDashboard");
    await act(async () => {
      render(<MemoryRouter initialEntries={["/?metric=zhvi"]}><HousingDashboard /><Where /></MemoryRouter>);
    });
    expectClosedDetails();
  });

  it.each(["503", "older release"])("keeps colors visible when details fail: %s", async reason => {
    if (reason === "503") m.processData.mockRejectedValue(new Error(reason));
    else m.processData.mockResolvedValue({ header: { built_utc: "older" }, buffers: {} });
    await mount();
    click("full colour");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("ZIP details could not load"));
    expect(map().dataset.painted).toBe("yes");
    if (reason === "503") {
      const calls = m.processData.mock.calls.length;
      click("Retry details");
      await waitFor(() => expect(m.processData.mock.calls.length).toBeGreaterThan(calls));
    }
  });
  it.each(["__proto__", "zhvi_yoy"])("clears an unpainted metric from the URL: %s", async bad => {
    await mount(`?metric=${bad}`);
    expect(metric().textContent).toBe("zhvi");
    await waitFor(() => expect(new URLSearchParams(address()).get("metric")).toBe("zhvi"));
  });

  it("recovers from a stale manifest by refetching it past the cache", async () => {
    m.boot.mockResolvedValue(null);
    m.fetchManifest.mockImplementation((fresh?: boolean) =>
      Promise.resolve(manifest(fresh ? "live" : "stale")));
    m.fetchPaint.mockImplementation((mf: ReturnType<typeof manifest>) =>
      mf.generated_utc === "stale" ? Promise.reject(new Error("404")) : Promise.resolve(paintBytes));

    await mountPainted();
    expect(m.fetchManifest).toHaveBeenCalledWith(true);
    expect(screen.queryByText("Unable to Load Data")).toBeNull();
  });

  it("goes back to the previous metric when the new one cannot load", async () => {
    await mountPainted();
    m.fetchManifest.mockResolvedValue(manifest("live"));
    m.fetchPaint.mockRejectedValue(new Error("offline"));

    await press("switch");
    await waitFor(() => expect(m.toast).toHaveBeenCalled());
    expect(metric().textContent).toBe("zhvi");
    expect(map().dataset.painted).toBe("yes");
  });

  it("clears a shared link's view on reset, even before the map was touched", async () => {
    await mount("?metric=zhvi&lat=39.7392&lng=-104.9903&zoom=9");
    await press("reset view");
    await waitFor(() => expect(address()).toBe("?metric=zhvi"));
  });

  it("shows the error page only when the first paint fails", async () => {
    m.boot.mockResolvedValue(null);
    m.fetchManifest.mockRejectedValue(new Error("manifest.json returned 500"));
    await mount();
    await waitFor(() => expect(screen.getByText("Unable to Load Data")).toBeTruthy());
  });
});
