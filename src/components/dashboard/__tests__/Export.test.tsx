import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { createRef, type ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { ExportSidebar } from "../export/ExportSidebar";
import { PrintStage, PrintStageRef } from "../export/PrintStage";
import type { ZipData } from "../map/types";
import { makeZip } from "@/test/zip-data";
import { BASEMAP_STYLE, withoutTransportation } from "@/lib/basemap";
import { type FakeMap, mockMapContainer } from "@/test/fake-map";

const maps: FakeMap[] = [];

vi.mock("maplibre-gl", async () => {
  const { FakeMap } = await import("@/test/fake-map");
  return {
    Map: class extends FakeMap {
      constructor(options: FakeMap["options"]) {
        super(options);
        maps.push(this);
        this.canvas.width = 100;
        this.canvas.height = 100;
        this.getZoom.mockReturnValue(4);
        this.triggerRepaint.mockImplementation(() => setTimeout(() => this.emit("render"), 0));
        this.once("style.load", () => {
          this.layers.set("water_line", { id: "water_line", "source-layer": "water" });
          for (const id of ["place_city_large", "place_city_small"]) this.layers.set(id, { id });
          this.emit("load");
        });
      }
    },
    setWorkerUrl: vi.fn(),
    addProtocol: vi.fn(),
  };
});
vi.mock("@/lib/pmtiles-protocol", () => ({ addPMTilesProtocol: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ trackError: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

const exportZip = (overrides: Partial<ZipData> = {}) => makeZip({
  zipCode: "90210", city: "Beverly Hills", county: "Los Angeles",
  state: "CA", metro: "Los Angeles", latitude: 34.09, longitude: -118.41,
  period_end: "2024-01-31", zhvi: 1_500_000, median_sale_price: 1_200_000,
  ...overrides,
});

const SAMPLE_ZIP_DATA = {
  "90210": exportZip(),
  "99501": exportZip({
    zipCode: "99501", city: "Anchorage", state: "AK", metro: "Anchorage",
    latitude: 61.21, longitude: -149.9, zhvi: 350_000,
  }),
  "96815": exportZip({
    zipCode: "96815", city: "Honolulu", state: "HI", metro: "Honolulu",
    latitude: 21.28, longitude: -157.83, zhvi: 850_000,
  }),
};

// Shipped ZHVI breaks, which put the sample ZIPs in classes 12, 5 and 10.
const BREAKS = [
  127911.2096, 157294.2195, 193426.9214, 237859.8149, 292499.5709,
  359690.85, 442316.9141, 543923.351, 668870.2204, 822519.1489,
  1011463.4044, 1243810.8218, 1529531.7198,
];

// Mainland corners create a width-bound fit with spare height.
const CONUS = [
  exportZip({ zipCode: "98101", state: "WA", latitude: 47.6, longitude: -122.3 }),
  exportZip({ zipCode: "33101", state: "FL", latitude: 25.8, longitude: -80.2 }),
  exportZip({ zipCode: "04101", state: "ME", latitude: 43.7, longitude: -70.3 }),
  exportZip({ zipCode: "99501", state: "AK", latitude: 61.21, longitude: -149.9 }),
  exportZip({ zipCode: "96815", state: "HI", latitude: 21.28, longitude: -157.83 }),
];
const defaultProps = {
  filteredData: Object.values(SAMPLE_ZIP_DATA), selectedMetric: "zhvi", breaks: BREAKS,
  regionScope: "national" as const, regionName: "United States", includeLegend: true, includeTitle: true,
};
const renderStage = (props: Partial<ComponentProps<typeof PrintStage>> = {}) =>
  render(<PrintStage {...defaultProps} {...props} />);
const renderSidebar = (props: Partial<ComponentProps<typeof ExportSidebar>> = {}) =>
  render(<ExportSidebar allZipData={SAMPLE_ZIP_DATA} selectedMetric="zhvi" breaks={BREAKS}
    onClose={vi.fn()} {...props} />, { wrapper: MemoryRouter });

const radio = (name: RegExp) => screen.getByRole("radio", { name });
const checkbox = (name: RegExp) => screen.getByRole("checkbox", { name });
const button = (name: RegExp) => screen.getByRole("button", { name });
const metroInput = () => screen.getByPlaceholderText(/type to search metros/i);
function openMetros() {
  fireEvent.click(radio(/^metro$/i));
  const input = metroInput();
  fireEvent.focus(input);
  return input;
}
function searchMetros(input: HTMLElement, name: string) {
  fireEvent.change(input, { target: { value: name } });
  act(() => vi.advanceTimersByTime(200));
}
const runTimers = () => act(async () => vi.runAllTimers());
async function advanceToMapReady() {
  await runTimers();
  await runTimers();
}

beforeEach(() => {
  maps.length = 0;
  vi.useFakeTimers();
  mockMapContainer();
  // A nonzero measured text width is needed for the PDF link boxes.
  HTMLCanvasElement.prototype.getContext = function (type: string) {
    if (type !== "2d") return null;
    const methods = [
      "fillRect", "fillText", "strokeRect", "drawImage", "save", "restore",
      "translate", "scale", "closePath", "beginPath", "moveTo", "lineTo", "stroke", "fill",
    ];
    return {
      ...Object.fromEntries(methods.map(method => [method, vi.fn()])),
      measureText: (text: string) => ({ width: text.length * 8 }),
    } as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext;
  HTMLImageElement.prototype.decode = async () => {};
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ExportSidebar", () => {
  it.each([SAMPLE_ZIP_DATA, {}])("renders the settings with or without ZIP data", allZipData => {
    renderSidebar({ allZipData });
    expect(screen.getByText("Export Settings")).toBeInTheDocument();
  });

  it("defaults to national and PNG, allows PDF, and closes through Cancel", () => {
    const onClose = vi.fn();
    renderSidebar({ onClose });
    expect(radio(/^national$/i)).toBeChecked();
    expect(radio(/png/i)).toBeChecked();
    const pdf = radio(/pdf/i);
    expect(pdf).toBeInTheDocument();
    fireEvent.click(pdf);
    expect(pdf).toBeChecked();
    fireEvent.click(button(/cancel/i));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("enables export only after maps load", async () => {
    renderSidebar();
    const exportButton = document.getElementById("btn-map-export")!;
    expect(exportButton).toBeDisabled();
    await advanceToMapReady();
    expect(exportButton).toBeEnabled();
  });

  it("shows the state dropdown in state scope", () => {
    renderSidebar();
    fireEvent.click(radio(/^state$/i));
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it.each([
    [null, "Anchorage"],
    ["ArrowDown", "Honolulu"],
    ["ArrowUp", "Los Angeles"],
  ])("selects the expected metro after %s and Enter", (key, metro) => {
    renderSidebar();
    const input = openMetros();
    expect(input).toBeInTheDocument();
    if (key) fireEvent.keyDown(input, { key });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByDisplayValue(metro)).toBeInTheDocument();
  });

  it("ranks metro matches by homes sold", () => {
    renderSidebar({ allZipData: {
      ...SAMPLE_ZIP_DATA,
      "90001": exportZip({ zipCode: "90001", homes_sold: 50 }),
      "92101": exportZip({ zipCode: "92101", metro: "San Diego", homes_sold: 10 }),
      "95110": exportZip({ zipCode: "95110", metro: "San Jose", homes_sold: 25 }),
      "95111": exportZip({ zipCode: "95111", metro: "San Jose", homes_sold: 15 }),
    } });
    const input = openMetros();
    const listed = () => screen.getAllByRole("option").map(option => option.textContent);
    expect(listed()).toEqual(["Los Angeles", "San Jose", "San Diego", "Anchorage", "Honolulu"]);
    searchMetros(input, "san");
    expect(listed()).toEqual(["San Jose", "San Diego"]);
  });

  it.each([/^legend$/i, /^title$/i])("toggles the %s checkbox", name => {
    renderSidebar();
    const toggle = checkbox(name);
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
  });

  it("allows city labels only below national scale", () => {
    renderSidebar();
    expect(checkbox(/^cities$/i)).toBeDisabled();
    fireEvent.click(radio(/^metro$/i));
    expect(checkbox(/^cities$/i)).not.toBeDisabled();
  });

  describe("colour scale", () => {
    const allZipData = {
      ...SAMPLE_ZIP_DATA,
      ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => {
        const zipCode = String(78701 + i);
        return [zipCode, exportZip({
          zipCode, city: "Austin", state: "TX", metro: "Austin, TX", zhvi: 300_000 + i * 25_000, rel: 2,
        })];
      })),
    };
    const renderScale = (onClose = vi.fn()) => renderSidebar({
      allZipData, classing: { scheme: "quantile", break_gate: "rankable" }, onClose,
    });
    function pickMetro(name: string) {
      const input = openMetros();
      searchMetros(input, name);
      fireEvent.keyDown(input, { key: "Enter" });
    }

    it("explains the scale and closes the note before the dialog", () => {
      const onClose = vi.fn();
      renderScale(onClose);
      fireEvent.click(button(/about the color scale/i));
      expect(screen.getByRole("note")).toHaveTextContent(/National:.*national values/i);
      expect(screen.getByRole("note")).toHaveTextContent(/Local:.*selected area/i);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("note")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("enables local scale for a metro and repaints and renames the key without rebuilding", async () => {
      renderScale();
      expect(radio(/local scale/i)).toBeDisabled();
      pickMetro("Austin");
      expect(radio(/metro scale/i)).toBeEnabled();
      expect(screen.queryByText(/\(Austin, TX scale\)$/)).toBeNull();
      await advanceToMapReady();
      const built = maps.length;
      const classOf = (zip: string) => maps.at(-1)!.setFeatureState.mock.calls
        .filter(([target]) => target.id === zip).at(-1)?.[1].k;
      expect([classOf("78701"), classOf("78720")]).toEqual([5, 9]);
      fireEvent.click(radio(/metro scale/i));
      expect(screen.getByText(/\(Austin, TX scale\)$/)).toBeInTheDocument();
      await runTimers();
      expect(maps).toHaveLength(built);
      expect([classOf("78701"), classOf("78720")]).toEqual([0, 13]);
      expect(button(/export png/i)).toBeEnabled();
    });

    it("keeps the national scale for an area too small to cut", () => {
      renderScale();
      pickMetro("Anchorage");
      fireEvent.click(radio(/metro scale/i));
      expect(screen.getByText(/too few ZIP codes here/i)).toBeInTheDocument();
      expect(screen.queryByText(/scale\)$/)).toBeNull();
    });
  });
});

describe("PrintStage", () => {
  it.each(["style error", "timeout"])("reports a %s without marking ready", async failure => {
    const onReady = vi.fn();
    const onError = vi.fn();
    renderStage({ onReady, onError });
    if (failure === "style error") {
      act(() => maps[0].emit("error", { error: { message: "style 503" } }));
      await runTimers();
      expect(onError).toHaveBeenCalledOnce();
    } else {
      maps[0].loaded.mockReturnValue(false);
      await act(async () => vi.advanceTimersByTimeAsync(10_100));
      expect(onError).toHaveBeenCalled();
    }
    expect(onReady).not.toHaveBeenCalled();
  });

  it("rejects a national export when an inset fails during capture", async () => {
    const ref = createRef<PrintStageRef>();
    renderStage({ ref, filteredData: CONUS });
    await advanceToMapReady();
    const assertion = expect(ref.current!.exportToCanvas()).rejects.toThrow("failed during capture");
    act(() => maps[1].emit("error", { error: { message: "tile failed" } }));
    await runTimers();
    await assertion;
  });

  it("shows national title and insets, labels scales and reports ready once", async () => {
    const onReady = vi.fn();
    renderStage({ onReady });
    expect(screen.getByText(/rendering map/i)).toBeInTheDocument();
    expect(screen.getByText(/by ZIP Code/i)).toBeInTheDocument();
    expect(screen.getByText(/United States/)).toBeInTheDocument();
    expect(screen.getByText("ALASKA")).toBeInTheDocument();
    expect(screen.getByText("HAWAII")).toBeInTheDocument();
    await advanceToMapReady();
    expect(onReady).toHaveBeenCalled();
    expect(screen.getByText(/^ALASKA · [\d.]+× scale$/)).toBeInTheDocument();
    expect(screen.getByText(/^HAWAII · [\d.]+× scale$/)).toBeInTheDocument();
    await runTimers();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("dates the subtitle from the records", () => {
    renderStage({ selectedMetric: "median_sale_price" });
    expect(screen.getByText(/United States\s+·\s+Data through January 31, 2024/)).toBeInTheDocument();
    const clockDerived = new Date(new Date().setMonth(new Date().getMonth() - 1))
      .toLocaleDateString("en-US", { month: "long", year: "numeric" });
    expect(screen.queryByText(`United States • ${clockDerived}`)).toBeNull();
    expect(screen.queryByText(/3 months ending/)).toBeNull();
  });

  it("omits unknown dates", () => {
    const undated = Object.values(SAMPLE_ZIP_DATA).map(z => ({ ...z, period_end: null }));
    renderStage({ selectedMetric: "median_sale_price", filteredData: undated });
    expect(screen.getByText("United States")).toBeInTheDocument();
  });

  it.each([true, false])("names and links the site at the title's level, with the title %s", includeTitle => {
    renderStage({ includeTitle });
    const title = screen.queryByText(/by ZIP Code/i);
    expect(title !== null).toBe(includeTitle);
    const link = screen.getByRole("link", { name: "Domapus Housing Market Analysis" });
    expect(link).toHaveAttribute("href", "https://jasperwchen.github.io/Domapus/");
    if (title) {
      expect(link.style.top).toBe(title.style.top);
      expect(screen.getByText("Domapus").style.fontSize).toBe(title.style.fontSize);
    }
  });

  it("spends the mainland fit's spare height pushing states off the insets", async () => {
    renderStage({ filteredData: CONUS });
    await advanceToMapReady();
    const padding = maps[0].fitBounds.mock.lastCall![1].padding as { top: number; bottom: number };
    expect(typeof padding).toBe("object");
    expect(padding.bottom).toBeGreaterThan(padding.top);
  });

  it("keeps state maps symmetric and omits their insets", async () => {
    renderStage({ filteredData: [exportZip()], regionScope: "state", regionName: "California" });
    expect(screen.queryByText("ALASKA")).toBeNull();
    expect(screen.queryByText("HAWAII")).toBeNull();
    await advanceToMapReady();
    expect(maps[0].fitBounds.mock.lastCall![1].padding).toBe(24);
  });

  it("exports a full-size, filtered map with links for each brand", async () => {
    const ref = createRef<PrintStageRef>();
    renderStage({ ref });
    await advanceToMapReady();
    expect(maps[0].options.pixelRatio).toBe(3);
    for (const map of maps) {
      expect(map.options.style).toBeUndefined();
      expect(map.setStyle).toHaveBeenCalledWith(BASEMAP_STYLE, { transformStyle: withoutTransportation });
    }
    const pending = ref.current!.exportToCanvas();
    await runTimers();
    const { canvas, links } = await pending;
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(canvas.width).toBe(3600);
    expect(canvas.height).toBe(2700);
    expect(links.map(link => link.url)).toEqual([
      "https://jasperwchen.github.io/Domapus/",
      "https://www.redfin.com/news/data-center/",
      "https://www.zillow.com/research/data/",
    ]);
  });

  const stateWrites = () => maps.flatMap(map => map.setFeatureState.mock.calls);
  const fills = () => maps.flatMap(map => map.addLayer.mock.calls)
    .map(([layer]) => layer).filter(layer => layer.id === "zips-fill");

  it("uses the manifest's classes and the live map's opaque match expression", async () => {
    renderStage();
    await advanceToMapReady();
    const byZip = new Map(stateWrites().map(([target, state]) => [String(target.id), state.k]));
    expect(byZip.get("90210")).toBe(12);
    expect(byZip.get("99501")).toBe(5);
    expect(byZip.get("96815")).toBe(10);
    expect(fills().length).toBeGreaterThan(0);
    for (const layer of fills()) {
      const paint = layer.paint as Record<string, unknown>;
      const color = paint["fill-color"] as unknown[];
      expect(color[0]).toBe("match");
      expect(color[1]).toEqual(["coalesce", ["feature-state", "k"], -1]);
      expect(paint["fill-opacity"]).toBe(1);
    }
  });

  it("still adds a fill layer when every value ties", async () => {
    const tied = Array.from({ length: 20 }, (_, i) =>
      exportZip({ zipCode: `1500${i}`, state: "PA", metro: "Pittsburgh, PA", zhvi: 250_000 }));
    renderStage({ filteredData: tied, regionScope: "metro", regionName: "Pittsburgh, PA" });
    await advanceToMapReady();
    expect(fills()).toHaveLength(1);
    expect(new Set(stateWrites().map(([, state]) => state.k))).toEqual(new Set([4]));
  });

  it("holds the export back when breaks are missing", async () => {
    renderStage({ breaks: null });
    await advanceToMapReady();
    expect(screen.getByText(/colour scale unavailable/i)).toBeInTheDocument();
    expect(maps).toHaveLength(0);
  });

  it("toggles cities without rebuilding", async () => {
    const one = [exportZip({ state: "PA", metro: "Pittsburgh, PA" })];
    const props = { ...defaultProps, filteredData: one, regionScope: "metro" as const, regionName: "Pittsburgh, PA" };
    const { rerender } = renderStage({ ...props, showCities: false });
    await advanceToMapReady();
    const built = maps.length;
    rerender(<PrintStage {...props} showCities />);
    await runTimers();
    expect(maps).toHaveLength(built);
    const shown = maps[0].setLayoutProperty.mock.calls
      .filter(([id, prop, value]) => id.includes("place_city") && prop === "visibility" && value === "visible");
    expect(shown.length).toBeGreaterThan(0);
  });
});
