import { describe, it, expect, vi, afterEach } from "vitest";
import { render, renderHook, act, cleanup, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Link, useLocation, useNavigate } from "react-router-dom";
import { useEffect, type PropsWithChildren } from "react";
import { useUrlState } from "@/hooks/useUrlState";
import { MapPresence } from "../map-presence";

let mounts = 0;
vi.mock("@/pages/Index", () => ({
  default: function Index() {
    useEffect(() => { mounts++; }, []);
    return <Link to="/methodology/?zip=80113">Methodology</Link>;
  },
}));
vi.mock("@/pages/Methodology", () => ({
  default: () => <Link to="/?zip=80113">Map</Link>,
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

function Presence({ children }: PropsWithChildren) {
  const visible = useLocation().pathname === "/";
  return <MapPresence.Provider value={{ alive: true, visible }}>{children}</MapPresence.Provider>;
}

function mountHook() {
  const { result } = renderHook(() => ({
    hook: useUrlState(), search: useLocation().search, nav: useNavigate(),
  }), {
    wrapper: ({ children }: PropsWithChildren) => (
      <MemoryRouter initialEntries={["/?zip=80113"]}><Presence>{children}</Presence></MemoryRouter>
    ),
  });
  const last = () => result.current;
  return { last, go: (to: string) => act(() => last().nav(to)) };
}

describe("the map kept behind another page", () => {
  it.each([
    ["80113", true],
    ["10001", false],
  ])("applies a navigation on return to ZIP %s only if changed", (zip, same) => {
    const { last, go } = mountHook();
    const before = last().hook.navigation;
    go("/methodology/?zip=80113");
    go(`/?zip=${zip}`);
    expect(last().hook.navigation === before).toBe(same);
    expect(last().hook.navigation.search).toBe(`?zip=${zip}`);
  });

  it("writes nothing while hidden", () => {
    const { last, go } = mountHook();
    go("/methodology/?zip=80113");
    act(() => last().hook.setUrlState({ zip: "10001" }));
    expect(last().search).toBe("?zip=80113");
  });
});

describe("App", () => {
  it("mounts the map once and hides it behind methodology", async () => {
    mounts = 0;
    window.history.replaceState(null, "", "/?zip=80113");
    const { default: App } = await import("@/App");
    render(<App />);
    fireEvent.click(await screen.findByText("Methodology"));
    await screen.findByText("Map");
    const wrapper = screen.getByText("Methodology", { selector: "a" }).closest("div[aria-hidden]") as HTMLElement;
    expect(wrapper.style.opacity).toBe("0");
    expect(wrapper.inert).toBe(true);
    fireEvent.click(screen.getByText("Map"));
    expect(screen.queryByText("Map")).toBeNull();
    expect(mounts).toBe(1);
  });
});
