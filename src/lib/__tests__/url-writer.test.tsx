import { describe, it, expect, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { flushSync } from "react-dom";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import type { PropsWithChildren } from "react";
import { useUrlState, type UrlState } from "@/hooks/useUrlState";
import { routerBasename } from "../router-basename";

// Dropping the trailing slash sends every copied link through a GitHub Pages redirect.
function mount(base: string, start: string) {
  window.history.replaceState(null, "", start);
  const { result, rerender } = renderHook(useUrlState, {
    wrapper: ({ children }: PropsWithChildren) => (
      <BrowserRouter basename={routerBasename(base)}>
        <Routes><Route path="/" element={children} /></Routes>
      </BrowserRouter>
    ),
  });
  const { setUrlState } = result.current;
  return { setUrlState, rerender, write: (updates: Partial<UrlState>) => act(() => setUrlState(updates)) };
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("the URL the app writes", () => {
  it.each([
    ["production", "/Domapus/"],
    ["a PR preview", "/Domapus/pr-preview/pr-5/"],
    ["the dev server", "/"],
  ])("keeps the base path's trailing slash on %s", (_label, base) => {
    const { write } = mount(base, `${base}?metric=zhvi`);
    write({ zip: "80113" });
    expect(window.location.pathname).toBe(base);
    expect(new URLSearchParams(window.location.search).get("zip")).toBe("80113");
    expect(new URLSearchParams(window.location.search).get("metric")).toBe("zhvi");
  });

  it("keeps the slash when the last parameter is removed", () => {
    const { write } = mount("/Domapus/", "/Domapus/?zip=80113");
    write({ zip: undefined });
    expect(window.location.pathname + window.location.search).toBe("/Domapus/");
  });

  it("keeps a ZIP written just before an urgent render, as on a slow phone", () => {
    const { setUrlState, rerender } = mount("/Domapus/", "/Domapus/");
    act(() => {
      setUrlState({ zip: "60614" });
      flushSync(() => rerender());
      setUrlState({ lat: 41.9, lng: -87.7 });
    });
    expect(window.location.search).toBe("?zip=60614&lat=41.9&lng=-87.7");
  });

  it("accepts a base without the slash, as an older Vite config would pass", () => {
    expect(routerBasename("/Domapus")).toBe("/Domapus/");
  });
});
