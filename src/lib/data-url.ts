// PR previews set VITE_DATA_BASE to the production data directory so they don't
// ship their own 92 MB copy of the tileset. vite.config.ts always defines it.
export function dataUrl(file: string): string {
  return new URL(`${import.meta.env.VITE_DATA_BASE}${file}`, window.location.origin).href;
}

// The caller supplies the timeout and cache policy for each data file.
export function fetchData<T>(file: string, read: (response: Response) => Promise<T>, options?: RequestInit) {
  return fetch(dataUrl(file), options).then(response => {
    if (!response.ok) throw new Error(`${file} returned ${response.status}`);
    return read(response);
  });
}

// Share in-flight and completed requests, but allow a retry after an invalid body or failure.
export function cachedRequest<T>(
  cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>, valid?: (value: T) => boolean,
): Promise<T> {
  const existing = cache.get(key);
  if (existing) return existing;
  const promise = load().then(value => {
    if (valid && !valid(value)) cache.delete(key);
    return value;
  }, error => {
    cache.delete(key);
    throw error;
  });
  cache.set(key, promise);
  return promise;
}
