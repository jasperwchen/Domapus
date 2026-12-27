import { useLocation, useSearchParams } from 'react-router-dom';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLatest } from './use-latest';
import { useMapPresence } from '@/lib/map-presence';

export interface UrlState {
  zip?: string;
  /** The second ZIP of an open comparison. */
  compare?: string;
  metric?: string;
  lat?: number;
  lng?: number;
  zoom?: number;
  /** west,south,east,north. Landing pages send it, so the map fits the area at any size. */
  bounds?: string;
}

export interface View {
  lat?: number;
  lng?: number;
  zoom?: number;
  bounds?: [[number, number], [number, number]];
}

export function parseView(params: URLSearchParams): View {
  const read = (key: string, min: number, max: number) => {
    const raw = params.get(key);
    const n = raw?.trim() ? Number(raw) : NaN;
    return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
  };
  const lat = read("lat", -85.051129, 85.051129);
  const lng = read("lng", -180, 180);
  const valid = lat !== undefined && lng !== undefined;
  const zoom = read("zoom", 2, 18);
  if (valid || zoom !== undefined) return { lat: valid ? lat : undefined, lng: valid ? lng : undefined, zoom };
  const edges = params.get("bounds")?.split(",").map(Number) ?? [];
  const [w, s, e, n] = edges;
  const fits = edges.length === 4 && edges.every(Number.isFinite)
    && w >= -180 && e <= 180 && w < e && s >= -85 && n <= 85 && s < n;
  return { bounds: fits ? [[w, s], [e, n]] : undefined };
}

export function useUrlState() {
  const location = useLocation();
  const [navigation, setNavigation] = useState(location);
  const ownSearchRef = useRef<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  // The router commits a write as a low-priority update. A render before that still sees the old
  // address, and copying it back made the next viewport write drop the ZIP on slow devices.
  const paramsRef = useRef(searchParams);
  useLayoutEffect(() => { paramsRef.current = searchParams; }, [searchParams]);
  const writerRef = useLatest(setSearchParams);
  const debounceTimerRef = useRef<number>();
  const { visible } = useMapPresence();
  const visibleRef = useLatest(visible);
  // Returning to the same search must leave the camera and panels alone.
  const shownSearchRef = useRef(location.search);
  const hiddenRef = useRef(!visible);
  const cancelPending = useCallback(() => {
    window.clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = undefined;
  }, []);
  useLayoutEffect(() => {
    if (!visible) {
      hiddenRef.current = true;
      return;
    }
    const returning = hiddenRef.current;
    hiddenRef.current = false;
    if (returning && location.search === shownSearchRef.current) return;
    shownSearchRef.current = location.search;
    if (ownSearchRef.current === location.search) {
      ownSearchRef.current = null;
      return;
    }
    ownSearchRef.current = null;
    cancelPending();
    setNavigation(location);
  }, [location, visible, cancelPending]);
  useEffect(() => cancelPending, [cancelPending]);

  const setUrlState = useCallback((updates: Partial<UrlState>, debounce = false) => {
    const updateParams = () => {
      // Hidden behind another page, a write would put the map's address over that page's.
      if (!visibleRef.current) return;
      // Delayed viewport writes must merge with the latest selection, including a close.
      const newParams = new URLSearchParams(paramsRef.current);
      Object.entries(updates).forEach(([key, value]) => {
        if (value == null) newParams.delete(key);
        else newParams.set(key, String(value));
      });
      paramsRef.current = newParams;
      ownSearchRef.current = newParams.size ? `?${newParams}` : '';
      writerRef.current(newParams, { replace: true });
    };

    if (debounce) {
      cancelPending();
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = undefined;
        updateParams();
      }, 500);
    } else {
      updateParams();
    }
  }, [paramsRef, writerRef, visibleRef, cancelPending]);

  return { setUrlState, navigation };
}
