// PMTiles Protocol handler for MapLibre GL
import { FetchSource, PMTiles, Protocol, type RangeResponse } from 'pmtiles';
import { addProtocol } from 'maplibre-gl';
import type { AddProtocolAction, GetResourceResponse, AddProtocolResponseData } from 'maplibre-gl';
import { trackError } from './analytics';
import { dataUrl } from './data-url';

let protocolAdded = false;

/** How long a finished tile stays shareable, for a second source that asks a little later. */
const KEEP_MS = 5_000;

export class HeaderPrefixSource extends FetchSource {
  private prefix?: RangeResponse;

  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    if (offset === 0 && length === 16_384) {
      this.prefix = undefined;
      this.prefix = await super.getBytes(offset, length, signal, etag);
      return this.prefix;
    }
    // PMTiles caches the root itself. The first leaf (bytes 906-9906) is also in the header response.
    const end = offset + length;
    if (this.prefix && this.prefix.etag === etag && end <= this.prefix.data.byteLength) {
      signal?.throwIfAborted();
      return { ...this.prefix, data: this.prefix.data.slice(offset, end) };
    }
    return super.getBytes(offset, length, signal, etag);
  }
}

/**
 * One fetch per tile URL however many sources ask for it. The map reads the ZIP tileset
 * through two sources (classes on one, highlight flags on the other), and each fetched every
 * tile: +1.34 MB and +7 requests on a cold load. Each caller gets its own copy of the bytes,
 * because MapLibre transfers the ArrayBuffer to a worker and detaches it. The shared fetch is
 * aborted only once every caller has aborted.
 */
export function shareTileFetches(load: AddProtocolAction): AddProtocolAction {
  const shared = new Map<string, {
    result: Promise<GetResourceResponse<AddProtocolResponseData>>;
    controller: AbortController;
    waiting: number;
  }>();
  return (params, abort) => {
    if (params.type === "json") return load(params, abort);
    const key = params.url;
    let entry = shared.get(key);
    if (!entry) {
      const controller = new AbortController();
      const result = load(params, controller);
      const created = { result, controller, waiting: 0 };
      shared.set(key, created);
      result.then(
        () => setTimeout(() => { if (shared.get(key) === created) shared.delete(key); }, KEEP_MS),
        () => { if (shared.get(key) === created) shared.delete(key); },
      );
      entry = created;
    }
    const mine = entry;
    mine.waiting++;
    abort.signal.addEventListener("abort", () => {
      if (--mine.waiting > 0) return;
      if (shared.get(key) === mine) shared.delete(key);
      mine.controller.abort();
    }, { once: true });
    // pmtiles answers with a Uint8Array; handing both callers the same one left the second
    // with a detached buffer and every one of its tiles errored.
    return mine.result.then((r) => ({
      ...r,
      data: r.data instanceof Uint8Array ? r.data.slice()
        : r.data instanceof ArrayBuffer ? r.data.slice(0) : r.data,
    }));
  };
}

export function addPMTilesProtocol() {
  if (protocolAdded) return;

  try {
    const protocol = new Protocol();
    protocol.add(new PMTiles(new HeaderPrefixSource(dataUrl("us_zip_codes.pmtiles"))));
    addProtocol('pmtiles', shareTileFetches(protocol.tile));
    protocolAdded = true;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "PMTiles protocol registration failed";
    console.warn('[PMTiles] Protocol registration warning:', err);
    trackError("pmtiles_protocol_failed", errMsg);
    protocolAdded = true; // Mark as added to prevent retries
  }
}
