import { useState, useMemo, useEffect, useRef, type ReactNode } from "react";
import { useLatest } from "@/hooks/use-latest";
import { ZipData } from "../map/types";
import {
  Check, Circle, Download, FileImage, Search, X, Settings2, Microscope, Palette, Info,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import * as RadioGroup from "@radix-ui/react-radio-group";
import { Root as Label } from "@radix-ui/react-label";
import * as Checkbox from "@radix-ui/react-checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { TopBarShell } from "../TopBar";
import { EmbedSection } from "../Embed";
import { PrintStage, PrintStageRef, EXPORT_CANVAS_W, EXPORT_CANVAS_H } from "./PrintStage";
import { cn } from "@/lib/utils";
import { jsPDF } from "jspdf";
import { toast } from "@/hooks/use-toast";
import { Action as ToastAction } from "@radix-ui/react-toast";
import { trackError } from "@/lib/analytics";
import { getStateName } from "@/lib/states";
import { METRICS } from "@/lib/metrics";
import { matchMetros, rankMetros } from "@/lib/metros";
import { areaBreaks } from "@/lib/classing";
import type { ClassingSpec } from "@/lib/class-source";

const REPO_URL = "https://github.com/jasperwchen/Domapus";
const STAR_CLICKED_KEY = "domapus:starred";
let starAskedThisSession = false;
const DISABLED_LABEL = "text-muted-foreground opacity-60 cursor-not-allowed";
const CHOICE_LABEL = "font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 " +
  "text-xs md:text-sm";
const RADIO_ITEM_CLASS = "aspect-square h-4 w-4 rounded-full border border-primary text-primary " +
  "ring-offset-background focus:outline-none focus-visible:ring-2 focus-visible:ring-ring " +
  "focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";
const CHECKBOX_CLASS = "peer h-4 w-4 shrink-0 rounded-sm border border-primary ring-offset-background " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 " +
  "disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary " +
  "data-[state=checked]:text-primary-foreground";
// Match GitHub's star yellow.
const STAR_ACTION_CLASS = "inline-flex h-8 shrink-0 items-center justify-center rounded-md border " +
  "border-[#eac54f] bg-[#eac54f] px-3 text-sm font-medium text-slate-900 ring-offset-background " +
  "transition-colors hover:bg-[#d9b23f] hover:border-[#d9b23f] focus:outline-none focus:ring-2 " +
  "focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none disabled:opacity-50";

function starAlreadyClicked(): boolean {
  try { return localStorage.getItem(STAR_CLICKED_KEY) === "1"; }
  catch { return false; }
}

function openRepo() {
  try { localStorage.setItem(STAR_CLICKED_KEY, "1"); } catch { /* private mode */ }
  window.open(REPO_URL, "_blank", "noopener,noreferrer");
}

function announceDone() {
  const ask = !starAskedThisSession && !starAlreadyClicked();
  if (!ask) {
    toast({ title: "Export complete", description: "Your map has been downloaded.", duration: 5000 });
    return;
  }
  starAskedThisSession = true;
  toast({
    title: "Export complete",
    description: "Domapus is free and open source. A star helps other people find it.",
    duration: 12000,
    action: <ToastAction className={STAR_ACTION_CLASS} altText="Star Domapus on GitHub" onClick={openRepo}>
      Star on GitHub
    </ToastAction>,
  });
}

function Section({ icon: Icon, title, short, info, infoRef, children }: {
  icon: typeof Download;
  title: string;
  short?: string;
  info?: ReactNode;
  infoRef?: React.RefObject<HTMLDivElement>;
  children: ReactNode;
}) {
  const heading = "flex items-center gap-2 text-xs md:text-sm font-medium";
  return (
    <div className="min-w-0 space-y-2 md:space-y-3">
      <div ref={infoRef} className={infoRef ? `relative ${heading}` : heading}>
        <Icon className="h-3.5 w-3.5 shrink-0" />
        {short && <span className="md:hidden">{short}</span>}
        <span className={short ? "hidden md:inline" : undefined}>{title}</span>
        {info}
      </div>
      {children}
    </div>
  );
}

function Choice({ id, label, disabled, children }: {
  id: string; label: string; disabled?: boolean; children: ReactNode;
}) {
  return (
    <div className="flex items-center space-x-2">
      {children}
      <Label className={cn(CHOICE_LABEL, disabled && DISABLED_LABEL)} htmlFor={id}>{label}</Label>
    </div>
  );
}

function Radios<T extends string>({ value, change, options, disabled, scale = false }: {
  value: T; change: (value: T) => void; options: Record<T, string>; disabled?: boolean; scale?: boolean;
}) {
  return (
    <RadioGroup.Root className="grid gap-2 space-y-1.5 md:space-y-2"
      value={value} onValueChange={v => change(v as T)} disabled={disabled}>
      {(Object.keys(options) as T[]).map(option => {
        const id = `${scale ? "s" : "r"}-${option}`;
        const label = options[option];
        return (
          <Choice key={id} id={id} label={label} disabled={disabled}>
            <RadioGroup.Item className={RADIO_ITEM_CLASS} value={option} id={id}
              aria-label={scale ? `${label} scale` : undefined}>
              <RadioGroup.Indicator className="flex items-center justify-center">
                <Circle className="h-2.5 w-2.5 fill-current text-current" />
              </RadioGroup.Indicator>
            </RadioGroup.Item>
          </Choice>
        );
      })}
    </RadioGroup.Root>
  );
}

interface ExportSidebarProps {
  zhviPeriod?: string | null;
  allZipData: Record<string, ZipData>;
  selectedMetric: string;
  breaks: readonly number[] | null;
  classing?: ClassingSpec | null;
  onClose: () => void;
}

export function ExportSidebar(props: ExportSidebarProps) {
  const { allZipData, selectedMetric, breaks, classing, onClose, zhviPeriod } = props;
  const [regionScope, setRegionScope] = useState<"national" | "state" | "metro">("national");
  const [colorScale, setColorScale] = useState<"national" | "region">("national");
  const [scaleInfoOpen, setScaleInfoOpen] = useState(false);
  const scaleInfoRef = useRef<HTMLDivElement>(null);
  const [selectedState, setSelectedState] = useState("");
  const [selectedMetro, setSelectedMetro] = useState("");

  const [metroSearch, setMetroSearch] = useState("");
  const [debouncedMetroSearch, setDebouncedMetroSearch] = useState("");
  const [isMetroListOpen, setIsMetroListOpen] = useState(false);
  const [activeMetro, setActiveMetro] = useState(0);
  const metroContainerRef = useRef<HTMLDivElement>(null);

  const [fileFormat, setFileFormat] = useState<"png" | "pdf">("png");
  const [customization, setCustomization] = useState({ Title: true, Legend: true, Cities: false });
  const { Title: includeTitle, Legend: includeLegend, Cities: showCities } = customization;

  const [isExporting, setIsExporting] = useState(false);
  const [mapStatus, setMapStatus] = useState<{ ready: boolean; error?: string }>({ ready: false });
  const { ready, error: mapError } = mapStatus;
  const [mapAttempt, setMapAttempt] = useState(0);

  const printStageRef = useRef<PrintStageRef>(null);

  const citiesAllowed = regionScope !== "national";
  const scaleAvailable = !!breaks && breaks.length > 0;

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedMetroSearch(metroSearch), 150);
    return () => clearTimeout(timer);
  }, [metroSearch]);

  useEffect(() => { setActiveMetro(0); }, [debouncedMetroSearch]);

  useEffect(() => {
    if (!isMetroListOpen) return;
    const el = metroContainerRef.current?.querySelector<HTMLElement>(`[data-idx="${activeMetro}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [activeMetro, isMetroListOpen]);

  const latest = useLatest({ isExporting, isMetroListOpen, scaleInfoOpen, onClose });
  useEffect(() => {
    function outside(event: MouseEvent) {
      const target = event.target as Node;
      if (metroContainerRef.current && !metroContainerRef.current.contains(target)) setIsMetroListOpen(false);
      if (scaleInfoRef.current && !scaleInfoRef.current.contains(target)) setScaleInfoOpen(false);
    }
    function escape(event: KeyboardEvent) {
      const { isExporting, isMetroListOpen, scaleInfoOpen, onClose } = latest.current;
      if (event.key !== "Escape" || isExporting || event.defaultPrevented) return;
      event.preventDefault();
      if (isMetroListOpen) setIsMetroListOpen(false);
      else if (scaleInfoOpen) setScaleInfoOpen(false);
      else onClose();
    }
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [latest]);

  const rows = useMemo(() => Object.values(allZipData), [allZipData]);
  const { availableStates, rankedMetros } = useMemo(() => {
    const states = new Set<string>();
    const metros = new Set<string>();
    const sold = new Map<string, number>();
    for (const row of rows) {
      const { state, metro, homes_sold } = row;
      if (metro) sold.set(metro, (sold.get(metro) ?? 0) + (homes_sold ?? 0));
      if (row[selectedMetric as keyof ZipData] == null) continue;
      if (state) states.add(state);
      if (metro) metros.add(metro);
    }
    const availableStates = [...states].map(code => ({ code, name: getStateName(code) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { availableStates, rankedMetros: rankMetros(metros, sold) };
  }, [rows, selectedMetric]);

  const filteredMetros = useMemo(
    () => matchMetros(rankedMetros, debouncedMetroSearch), [rankedMetros, debouncedMetroSearch],
  );

  const selection = regionScope === "state" ? selectedState : selectedMetro;
  const hasValidSelection = !citiesAllowed || !!selection;
  const filteredData = useMemo(() => {
    if (regionScope === "national") return rows;
    return selection ? rows.filter(row => row[regionScope] === selection) : [];
  }, [rows, regionScope, selection]);
  const withData = useMemo(() => filteredData.reduce((count, row) =>
    Number.isFinite(row[selectedMetric as keyof ZipData]) ? count + 1 : count, 0),
  [filteredData, selectedMetric]);
  const regionName = {
    state: getStateName(selectedState) || "Select a state",
    metro: selectedMetro || "Select a metro area",
    national: "United States",
  }[regionScope];
  const showCount = filteredData.length > 0;
  const scaleEnabled = citiesAllowed && hasValidSelection;
  const areaWord = { state: "State", metro: "Metro", national: "Local" }[regionScope];
  const wantsAreaScale = colorScale === "region" && scaleEnabled;
  const areaCut = useMemo(
    () => (wantsAreaScale ? areaBreaks(filteredData, selectedMetric, classing ?? {}) : null),
    [wantsAreaScale, filteredData, selectedMetric, classing],
  );
  const scaleNote = classing?.scheme === "equal_interval_0_100"
    ? "This metric uses the same 0 to 100% scale everywhere."
    : "Too few ZIP codes here with enough sales to set a scale, so the national scale is used.";

  const rendering = !ready && showCount && scaleAvailable;
  const disabled = !!mapError || isExporting || !ready || !showCount || !scaleAvailable;
  function getButtonText() {
    if (mapError) return "Map unavailable";
    if (isExporting) return "Exporting...";
    if (!scaleAvailable) return "Colour scale unavailable";
    if (!hasValidSelection) return regionScope === "state" ? "Select a state" : "Select a metro";
    if (rendering) return "Rendering...";
    return `Export ${fileFormat.toUpperCase()}`;
  }

  async function handleExport() {
    if (!printStageRef.current) return;

    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({
      event: "map_export_click",
      export_settings: {
        format: fileFormat,
        metric: selectedMetric,
        scope: regionScope,
        region_name: regionName,
        include_legend: includeLegend,
        include_title: includeTitle,
      },
    });

    setIsExporting(true);
    setIsMetroListOpen(false);
    setScaleInfoOpen(false);

    try {
      const { canvas, links, period } = await printStageRef.current.exportToCanvas();
      const safeRegion = regionName.replace(/[^a-zA-Z0-9 -]/g, "").replace(/[ -]+/g, "-");
      const stem = ["Domapus", selectedMetric, safeRegion, period].filter(Boolean).join("-");
      if (fileFormat === "png") {
        // Some browsers refuse an 8.7 MB base64 download URL.
        const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, "image/png"));
        if (!blob) throw new Error("Could not encode the PNG");
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.download = `${stem}.png`;
        link.href = url;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else {
        const imgData = canvas.toDataURL("image/png", 1.0);
        const MARGIN = 4;
        const pdf = new jsPDF({ orientation: "l", unit: "mm", format: "a4" });
        pdf.setProperties({
          title: `Domapus Export - ${METRICS[selectedMetric]?.label ?? selectedMetric}`,
          subject: `Real Estate Data for ${regionName}`,
          creator: "Domapus (https://jasperwchen.github.io/Domapus/)",
        });

        const usableWidth = pdf.internal.pageSize.getWidth() - 2 * MARGIN;
        const usableHeight = pdf.internal.pageSize.getHeight() - 2 * MARGIN;
        const aspect = canvas.width / canvas.height;
        const width = Math.min(usableWidth, usableHeight * aspect);
        const height = Math.min(usableHeight, usableWidth / aspect);
        const offsetX = MARGIN + (usableWidth - width) / 2;
        const offsetY = MARGIN + (usableHeight - height) / 2;
        pdf.addImage(imgData, "PNG", offsetX, offsetY, width, height);
        const scaleX = width / EXPORT_CANVAS_W;
        const scaleY = height / EXPORT_CANVAS_H;
        for (const { x, y, w, h, url } of links) {
          pdf.link(offsetX + x * scaleX, offsetY + y * scaleY, w * scaleX, h * scaleY, { url });
        }
        pdf.save(`${stem}.pdf`);
      }

      announceDone();
    } catch (error: unknown) {
      console.error("Export failed:", error);
      trackError("export_failed", error instanceof Error ? error.message : "Unknown export error");
      toast({ title: "Export Failed", description: "Something went wrong.", variant: "destructive" });
    } finally {
      setIsExporting(false);
    }
  }

  function selectMetro(name: string) {
    setSelectedMetro(name);
    setMetroSearch(name);
    setIsMetroListOpen(!name);
    if (!name) {
      setDebouncedMetroSearch("");
      setActiveMetro(0);
    }
  }

  const onMetroKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const count = filteredMetros.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!isMetroListOpen) setIsMetroListOpen(true);
      else if (count) {
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActiveMetro(i => (i + step + count) % count);
      }
    } else if (e.key === "Enter" && isMetroListOpen && count) {
      e.preventDefault();
      selectMetro(filteredMetros[Math.min(activeMetro, count - 1)]);
    }
  };

  let regionPicker: ReactNode;
  if (regionScope === "state") {
    regionPicker = (
      <Select value={selectedState} onValueChange={setSelectedState}>
        <SelectTrigger aria-label="Select a state" className="h-8 md:h-9">
          <SelectValue placeholder="Select a state" />
        </SelectTrigger>
        <SelectContent>
          {availableStates.map(({ code, name }) => (
            <SelectItem key={code} value={code}>{name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else if (regionScope === "metro") {
    regionPicker = (
      <div className="space-y-2 relative" ref={metroContainerRef}>
        <div className="relative">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Type to search metros..." value={metroSearch} role="combobox"
            aria-expanded={isMetroListOpen} aria-controls="metro-listbox"
            aria-autocomplete="list"
            aria-activedescendant={isMetroListOpen && filteredMetros.length > 0
              ? `metro-opt-${activeMetro}` : undefined}
            onKeyDown={onMetroKeyDown}
            onChange={(e) => {
              setMetroSearch(e.target.value);
              setIsMetroListOpen(true);
              if (selectedMetro && e.target.value !== selectedMetro) setSelectedMetro("");
            }}
            onFocus={(e) => {
              setIsMetroListOpen(true);
              const target = e.currentTarget;
              setTimeout(() => target.select(), 0);
            }}
            className="pl-8 h-8 md:h-9 pr-8 text-xs md:text-sm" />
          {metroSearch && (
            <button type="button" onClick={() => selectMetro("")}
              aria-label="Clear metro selection"
              className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {isMetroListOpen && (
          <div className="absolute z-10 w-full mt-1 bg-popover text-popover-foreground border rounded-md shadow-md max-h-[250px] overflow-y-auto">
            {filteredMetros.length > 0 ? (
              <div className="p-1" id="metro-listbox" role="listbox" aria-label="Metro areas">
                {filteredMetros.map((m, i) => (
                  <button key={m} id={`metro-opt-${i}`} data-idx={i}
                    type="button" role="option" tabIndex={-1}
                    aria-selected={i === activeMetro}
                    onMouseEnter={() => setActiveMetro(i)}
                    onClick={() => selectMetro(m)}
                    className={cn(
                      "relative flex w-full cursor-pointer select-none items-center rounded-sm py-1.5 px-2 text-left text-sm outline-none",
                      i === activeMetro && "bg-accent text-accent-foreground",
                      selectedMetro === m && "font-medium"
                    )}>
                    {m}
                  </button>
                ))}
              </div>
            ) : (
              <div className="py-6 text-center text-sm text-muted-foreground">No metro areas found.</div>
            )}
          </div>
        )}
      </div>
    );
  }

  const scaleInfo = (
    <>
      <button type="button" aria-label="About the color scale" aria-expanded={scaleInfoOpen}
        onClick={() => setScaleInfoOpen(o => !o)} className="-ml-1 text-muted-foreground hover:text-foreground">
        <Info className="h-3.5 w-3.5" />
      </button>
      {scaleInfoOpen && (
        <div role="note" className="absolute left-0 top-full z-20 mt-1 w-60 space-y-1.5 rounded-md border bg-popover p-3 text-xs font-normal leading-snug text-popover-foreground shadow-md">
          <p><strong>National:</strong> Based on national values, true across U.S.</p>
          <p>
            <strong>{areaWord}:</strong> Based on {areaWord} values, shows differences within the selected area.
          </p>
        </div>
      )}
    </>
  );

  return (
    <Modal label="Export map" busy={isExporting} onClose={onClose}
      className="fixed inset-0 bg-muted z-50 flex flex-col overflow-y-auto md:overflow-hidden md:bg-background">
      <TopBarShell page="export" onMap={() => { if (!isExporting) onClose(); }} />
      <div className="flex flex-col md:flex-row md:flex-1 md:min-h-0">
        {/* The dialog scrolls as one column on phones so browser controls cannot cover Cancel. */}
        <div className="order-1 md:order-2 w-full flex-none aspect-[4/3] md:aspect-auto md:flex-1 md:p-6 overflow-hidden flex flex-col bg-muted/30 md:min-h-0">
          <div className="flex-1 flex items-center justify-center min-h-0 w-full">
            {hasValidSelection ? (
              <PrintStage
                key={mapAttempt} ref={printStageRef} filteredData={filteredData}
                selectedMetric={selectedMetric} zhviPeriod={zhviPeriod} breaks={areaCut ?? breaks}
                scaleLabel={areaCut ? regionName : null} regionScope={regionScope} regionName={regionName}
                includeLegend={includeLegend} includeTitle={includeTitle} showCities={showCities}
                onReady={() => setMapStatus({ ready: true })}
                onLoading={() => setMapStatus({ ready: false })}
                onError={error => setMapStatus({ ready: false, error })}
              />
            ) : (
              <div className="bg-white/50 border border-dashed rounded-lg w-full h-full flex items-center justify-center text-muted-foreground text-sm">
                {regionScope === 'state' ? "Select a state to preview" : "Select a metro area to preview"}
              </div>
            )}
          </div>
        </div>

        <div className="order-2 md:order-1 w-full md:w-80 bg-background border-y md:border-y-0 md:border-r h-auto md:h-full md:shadow-xl flex flex-col md:max-h-full">
          <fieldset disabled={isExporting} className="p-3 md:p-4 space-y-3 md:space-y-4 md:flex-1 md:overflow-y-auto min-w-0">
            <div className="flex items-center gap-2">
              <Download className="h-4 w-4 text-primary" />
              <h2 className="text-base font-semibold">Export Settings</h2>
            </div>

            <EmbedSection metric={selectedMetric} />

            <div className="p-2 md:p-3 rounded-md border bg-muted/20">
              <div className="grid grid-cols-4 md:grid-cols-1 gap-x-2 gap-y-3 md:gap-4">
                <Section icon={Microscope} title="Region">
                  <Radios value={regionScope} change={setRegionScope}
                    options={{ national: "National", state: "State", metro: "Metro" }} />
                </Section>
                {(regionScope !== "national" || showCount) && (
                  <div className="order-5 col-span-4 md:order-none md:col-span-1 md:-mt-1 space-y-2 md:space-y-3">
                    {regionPicker}
                    {showCount && (
                      <p className="text-[11px] leading-snug text-muted-foreground tabular-nums">
                        {withData.toLocaleString()} of {filteredData.length.toLocaleString()} ZIP codes report this metric
                      </p>
                    )}
                  </div>
                )}

                <Section icon={Palette} title="Color scale" short="Scale"
                  info={scaleInfo} infoRef={scaleInfoRef}>
                  <Radios value={scaleEnabled ? colorScale : "national"} change={setColorScale}
                    scale disabled={!scaleEnabled} options={{ national: "National", region: areaWord }} />
                </Section>
                {wantsAreaScale && !areaCut && (
                  <p className="order-6 col-span-4 md:order-none md:col-span-1 md:-mt-2.5 text-[11px] leading-snug text-muted-foreground">{scaleNote}</p>
                )}

                <Section icon={Settings2} title="Customization" short="Options">
                  <div className="space-y-1.5 md:space-y-2">
                    {(Object.keys(customization) as (keyof typeof customization)[]).map(label => {
                      const id = `c-${label.toLowerCase()}`;
                      const disabled = label === "Cities" && !citiesAllowed;
                      return (
                        <Choice key={id} id={id} label={label} disabled={disabled}>
                          <Checkbox.Root className={CHECKBOX_CLASS} id={id}
                            checked={customization[label] && !disabled} disabled={disabled}
                            onCheckedChange={v =>
                              setCustomization(current => ({ ...current, [label]: v === true }))}>
                            <Checkbox.Indicator className="flex items-center justify-center text-current">
                              <Check className="h-4 w-4" />
                            </Checkbox.Indicator>
                          </Checkbox.Root>
                        </Choice>
                      );
                    })}
                    {!citiesAllowed && (
                      <p className="hidden md:block text-[11px] leading-snug text-muted-foreground pl-6">
                        Unavailable at national scale
                      </p>
                    )}
                  </div>
                </Section>
                <Section icon={FileImage} title="File">
                  <Radios value={fileFormat} change={setFileFormat} options={{ png: "PNG", pdf: "PDF" }} />
                </Section>
              </div>
            </div>
          </fieldset>

          <div className="p-3 md:p-4 space-y-2 border-t bg-background"
            style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}>
            {mapError && <p role="alert" className="text-sm text-destructive">
              {mapError} <button className="underline" onClick={() => setMapAttempt(n => n + 1)}>Retry maps</button>
            </p>}
            <Button id="btn-map-export" onClick={handleExport} disabled={disabled} className="w-full" size="default">
              {(isExporting || rendering) && (
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
              )}
              {!isExporting && showCount && ready && (
                <Download className="h-4 w-4 mr-2" />
              )}
              {getButtonText()}
            </Button>
            <Button onClick={onClose} variant="outline" className="w-full" disabled={isExporting}>Cancel</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
