import { useEffect, useLayoutEffect, useMemo, useRef, useState, lazy, Suspense, type CSSProperties } from 'react';
import { Toaster } from "@/components/ui/toaster";
import { Provider as TooltipProvider } from "@radix-ui/react-tooltip";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { MapPresence } from "@/lib/map-presence";
import NotFound from "./pages/NotFound";
import { trackError } from './lib/analytics';
import { routerBasename } from './lib/router-basename';

const Methodology = lazy(() => import("./pages/Methodology"));
const Index = lazy(() => import("./pages/Index"));

const basename = routerBasename(import.meta.env.BASE_URL);

const App = () => {
  useEffect(() => {
    const handleGlobalError = (event: ErrorEvent) => trackError("javascript_crash", event.message);

    const handlePromiseError = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const aborted = ['signal is aborted', 'Request superseded', 'user aborted'];
      if (reason?.name === 'AbortError' ||
          (typeof reason?.message === 'string' && aborted.some(text => reason.message.includes(text)))) {
        event.preventDefault();
        return;
      }
      const message = reason?.message || "Unhandled Promise Rejection";
      trackError("promise_error", message);
    };

    window.addEventListener('error', handleGlobalError);
    window.addEventListener('unhandledrejection', handlePromiseError);

    return () => {
      window.removeEventListener('error', handleGlobalError);
      window.removeEventListener('unhandledrejection', handlePromiseError);
    };
  }, []);

  return (
    <TooltipProvider>
      <Toaster />
      <BrowserRouter basename={basename}>
        <Pages />
      </BrowserRouter>
    </TooltipProvider>
  );
};

const loading = <div className="h-screen w-screen flex items-center justify-center bg-background"><div className="animate-pulse text-muted-foreground">Loading...</div></div>;

// Keep map size and prevent descendants from overriding visibility or pointer events.
const HIDDEN: CSSProperties = { position: "fixed", inset: 0, zIndex: -1, opacity: 0, visibility: "hidden" };

// Retain the map after its first visit. A direct methodology entry never mounts it.
function Pages() {
  const onMap = useLocation().pathname === "/";
  const [alive, setAlive] = useState(onMap);
  if (onMap && !alive) setAlive(true);
  const presence = useMemo(() => ({ alive, visible: onMap }), [alive, onMap]);
  // A property, not a prop: React 18 does not know the attribute.
  const wrapper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (wrapper.current) wrapper.current.inert = !onMap; }, [alive, onMap]);

  return (
    <MapPresence.Provider value={presence}>
      {alive && (
        <div ref={wrapper} style={onMap ? undefined : HIDDEN} aria-hidden={onMap ? undefined : true}>
          <Suspense fallback={loading}><Index /></Suspense>
        </div>
      )}
      {!onMap && (
        <Suspense fallback={loading}>
          <Routes>
            <Route path="/methodology" element={<Methodology />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      )}
    </MapPresence.Provider>
  );
}

export default App;
