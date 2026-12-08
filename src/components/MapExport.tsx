import { useState, useEffect, lazy, Suspense } from "react";
import { Download, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ZipTable } from "@/lib/zip-table";
import type { ClassingSpec } from "@/lib/class-source";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMapPresence } from "@/lib/map-presence";

const ExportSidebar = lazy(() => import("./dashboard/export/ExportSidebar").then(m => ({ default: m.ExportSidebar })));

interface MapExportProps {
  store: ZipTable | null;
  onOpen: () => void;
  selectedMetric: string;
  /** The class boundaries the map is painting, from the manifest. Passed
   *  through so the exported map is coloured by the same authority as the live
   *  one instead of re-deriving a scale of its own. */
  breaks: readonly number[] | null;
  /** The metric's scheme and break gate, so the export can cut a state or metro scale. */
  classing?: ClassingSpec | null;
  onExportModeChange: (isExportMode: boolean) => void;
}

export function MapExport({ store, onOpen, selectedMetric, breaks, classing = null, onExportModeChange }: MapExportProps) {
  const [isExportMode, setIsExportMode] = useState(false);
  const isMobile = useIsMobile();
  const { visible } = useMapPresence();

  useEffect(() => {
    onExportModeChange(isExportMode);
  }, [isExportMode, onExportModeChange]);

  // Leaving for methodology from the export's top bar closes it: the dialog sits in the
  // browser's top layer, above the page that replaced the map.
  useEffect(() => {
    if (!visible) setIsExportMode(false);
  }, [visible]);

  const handleClose = () => {
    setIsExportMode(false);
  };

  const handleExportClick = () => {
    onOpen();
    setIsExportMode(true);
  };

  const loading = (
    <div className="absolute right-0 top-0 z-30 h-full w-80 bg-dashboard-panel border-l border-dashboard-border flex items-center justify-center">
      <Button variant="ghost" size="icon" className="absolute right-2 top-2" onClick={handleClose} aria-label="Close export">
        <X className="h-5 w-5" />
      </Button>
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" role="status" aria-label="Loading export" />
    </div>
  );

  return (
    <>
      <Button variant="outline" size="sm" onClick={handleExportClick} aria-label="Export map" title="Export map">
        <Download className="h-4 w-4" />
        {!isMobile && <span>Export</span>}
      </Button>
      {visible && isExportMode && (store ? (
        <Suspense fallback={loading}>
          <ExportSidebar
            allZipData={store.toRecord()}
            zhviPeriod={store.header.zhvi_month ?? null}
            selectedMetric={selectedMetric}
            breaks={breaks}
            classing={classing}
            onClose={handleClose}
          />
        </Suspense>
      ) : loading)}
    </>
  );
}
