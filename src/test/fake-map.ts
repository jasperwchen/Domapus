import { vi } from "vitest";

type Layer = {
  id: string;
  type?: string;
  source?: string;
  "source-layer"?: string;
  paint?: Record<string, unknown>;
  layout?: object;
};
type Handler = (payload?: unknown) => void;
type Hit = { properties?: Record<string, unknown>; state?: { k: number } };

export class FakeMap {
  static lastInstance: FakeMap;
  static autoStyleLoad = true;

  handlers = new Map<string, Set<Handler>>();
  sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  layers = new Map<string, Layer>();
  state = new Map<string, Record<string, unknown>>();
  canvas = document.createElement("canvas");

  constructor(public options: { style?: unknown; pixelRatio?: number } = {}) {
    FakeMap.lastInstance = this;
  }

  // MapLibre retains state by feature id, including ZIPs offscreen.
  setFeatureState = vi.fn(({ id }: { id: string; source?: string }, value: Record<string, unknown>) => {
    this.state.set(id, { ...this.state.get(id), ...value });
  });
  scrollZoom = { setZoomRate: vi.fn() };
  flyTo = vi.fn();
  easeTo = vi.fn();
  project = vi.fn(() => ({ x: 0, y: 0 }));
  jumpTo = vi.fn();
  fitBounds = vi.fn();
  paintWrites = vi.fn();
  setPaintProperty = this.paintWrites;
  setLayoutProperty = vi.fn();
  resize = vi.fn();
  triggerRepaint = vi.fn();
  getZoom = vi.fn(() => 5);
  isSourceLoaded = vi.fn((id: string) => this.sources.has(id));
  isStyleLoaded = vi.fn(() => true);
  loaded = vi.fn(() => true);
  queryRenderedFeatures = vi.fn<() => Hit[]>(() => []);

  setStyle = vi.fn<(style: unknown, options?: unknown) => void>(style => {
    this.sources.clear();
    this.layers.clear();
    this.state.clear();
    if (FakeMap.autoStyleLoad || typeof style === "object") setTimeout(() => this.emit("style.load"), 0);
  });

  on(event: string, handler: Handler) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(handler);
  }

  once(event: string, handler: Handler) {
    const listener: Handler = payload => {
      this.off(event, listener);
      handler(payload);
    };
    this.on(event, listener);
  }

  off(event: string, handler: Handler) {
    this.handlers.get(event)?.delete(handler);
  }

  emit(event: string, payload?: unknown) {
    for (const handler of [...this.handlers.get(event) ?? []]) handler(payload);
  }

  listenerCount() {
    return [...this.handlers.values()].reduce((n, handlers) => n + handlers.size, 0);
  }

  addControl(control: { onAdd?: (map: FakeMap) => HTMLElement }) {
    const el = control.onAdd?.(this);
    if (el) document.body.appendChild(el);
  }

  getCenter = () => ({ lat: 0, lng: 0 });
  getBounds = () => ({ getWest: () => -1, getSouth: () => -1, getEast: () => 1, getNorth: () => 1 });
  querySourceFeatures = () => [];
  getCanvas = () => this.canvas;

  remove() {
    this.emit("remove");
    this.handlers.clear();
  }

  addSource(id: string) {
    this.sources.set(id, { setData: vi.fn() });
  }

  addLayer = vi.fn<(layer: Layer, before?: string) => void>(layer => {
    this.layers.set(layer.id, layer);
  });

  getSource = (id: string) => this.sources.get(id);
  getLayer = (id: string) => this.layers.get(id);
  getStyle = () => ({ layers: [...this.layers.values()] });
}

export class FakePopup {
  setLngLat = () => this;
  setDOMContent = () => this;
  addTo = () => this;
  isOpen = () => true;
  remove() {}
}

export function mockMapContainer() {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 600 });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
}
