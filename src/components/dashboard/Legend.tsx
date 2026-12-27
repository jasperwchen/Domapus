import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useIsMobile } from "@/hooks/use-mobile";
import { ChevronDown, HelpCircle } from "lucide-react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { getMetricLabel } from "@/lib/metrics";
import { formatLegendValue, hasLegendBreaks, NO_DATA_LABEL, tickAt } from "@/lib/legend-format";
import { CHOROPLETH_COLORS, CHOROPLETH_GRADIENT_STOPS, NO_DATA_COLOR } from "@/lib/choropleth";
import { OUTLIER_COLORS } from "@/lib/choropleth-painter";

const TOOLTIP_CLASS = "z-50 overflow-hidden rounded-md border bg-popover px-3 py-1.5 text-sm " +
  "text-popover-foreground shadow-md animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out " +
  "data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 " +
  "data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 " +
  "data-[side=top]:slide-in-from-bottom-2";

interface LegendProps {
  selectedMetric: string;
  breaks?: readonly number[] | null;
  autoScale?: boolean;
  onAutoScaleChange?: (value: boolean) => void;
  showLisa?: boolean;
  onShowLisaChange?: (value: boolean) => void;
  reliability?: { rankableShare: number; impliedN: number } | null;
  outliers?: { total: number } | null;
  classCounts?: readonly number[] | null;
  /** Folds the phone legend while the detail sheet leaves it half the map to cover. */
  folded?: boolean;
}

export function Legend({
  selectedMetric, breaks, autoScale, onAutoScaleChange,
  showLisa, onShowLisaChange, reliability, outliers, classCounts, folded = false,
}: LegendProps) {
  const isMobile = useIsMobile();
  const { search } = useLocation();
  const [collapsed, setCollapsed] = useState(folded);
  const chosen = useRef(false);

  // Unfolding goes back to how the reader had it.
  useEffect(() => {
    setCollapsed(current => {
      if (folded) chosen.current = current;
      return folded || chosen.current;
    });
  }, [folded]);

  const colors = CHOROPLETH_COLORS;
  const liveBreaks = hasLegendBreaks(breaks) ? breaks : null;
  const counts = classCounts?.length === colors.length ? classCounts : null;
  const emptyCount = counts?.filter(count => count === 0).length ?? 0;
  const gradient = `linear-gradient(to ${isMobile ? "top" : "right"}, ${CHOROPLETH_GRADIENT_STOPS})`;
  const outlierLabel = isMobile ? "Outliers" : "Price Outliers";
  const toggles = [
    {
      id: "legend-auto-scale", checked: autoScale, onChange: onAutoScaleChange,
      label: "Adjust Contrast to View",
      help: "Recalculates the color scale based only on ZIP codes currently visible, restoring contrast for regions of similar value.",
    },
    {
      id: "legend-outliers", checked: showLisa, onChange: onShowLisaChange,
      label: `Highlight ${outliers ? `${outliers.total} ` : ""}${outlierLabel}`,
      help: "Highlights ZIP codes where prices are unusually high or low compared to neighboring areas.",
    },
  ].map(({ onChange, ...row }) => onChange && (
    <ToggleRow key={row.id} {...row} checked={!!row.checked} onChange={onChange} mobile={isMobile} />
  ));
  const outlierKey = showLisa && (!isMobile || onShowLisaChange) && (
    <div className={isMobile ? "space-y-1" : "space-y-1 pt-0.5"} aria-live="polite">
      <OutlierKey color={OUTLIER_COLORS.LH}
        label={isMobile ? "Cheap nearby" : "Cheap for its surroundings"} />
      <OutlierKey color={OUTLIER_COLORS.HL}
        label={isMobile ? "Expensive nearby" : "Expensive for its surroundings"} />
    </div>
  );
  const noData = (
    <div className={isMobile
      ? "mt-2 flex items-center gap-2 text-xs text-muted-foreground"
      : "flex items-center gap-2 pt-0.5 text-xs text-muted-foreground"}>
      <span className="inline-block h-2.5 w-2.5 rounded-[2px] border border-border"
        style={{ background: NO_DATA_COLOR }} aria-hidden="true" />
      <span>{NO_DATA_LABEL}</span>
    </div>
  );
  const ticks = liveBreaks && (
    <div className={isMobile
      ? "relative flex-1 text-xs font-medium tabular-nums text-muted-foreground"
      : "relative h-4"}>
      {tickAt(liveBreaks, isMobile ? 3 : 5, selectedMetric).map(({ i, label, pos }) => (
        <span key={i} className={isMobile
          ? "absolute left-0 translate-y-1/2 whitespace-nowrap"
          : "absolute top-0 -translate-x-1/2 text-xs font-medium tabular-nums text-muted-foreground whitespace-nowrap"}
          style={{ [isMobile ? "bottom" : "left"]: `${pos * 100}%` }}>
          {label}
        </span>
      ))}
    </div>
  );

  if (isMobile) {
    return (
      <div className="bg-card/95 backdrop-blur-sm shadow-lg border border-border rounded-lg p-3 w-[184px]">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand legend" : "Collapse legend"}
          className={`flex w-full items-center gap-1 text-left ${collapsed ? "" : "mb-2"}`}
        >
          <h3 className="flex-1 text-xs font-semibold text-foreground leading-tight truncate">
            {getMetricLabel(selectedMetric)}
          </h3>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${collapsed ? "" : "rotate-180"}`}
            aria-hidden="true"
          />
        </button>
        {!collapsed && (
          <>
            <div className="flex items-stretch gap-2 h-20">
              <div
                className="w-3 rounded-sm border border-border"
                style={{ background: gradient }}
                aria-hidden="true"
              />
              {ticks}
            </div>
            {noData}
            {emptyCount > 0 && (
              <p className="mt-1.5 text-xs leading-snug text-muted-foreground">
                {emptyCount === 1 ? "One class" : `${emptyCount} classes`} empty
                (drawn thin).
              </p>
            )}

            <div className="mt-3 space-y-2">
              {toggles}
              {outlierKey}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="border border-border rounded-lg px-4 py-3 w-full max-w-xs bg-card/95 backdrop-blur-sm shadow-xl">
      <h3 className="text-sm font-semibold mb-2.5 text-foreground leading-tight">
        {getMetricLabel(selectedMetric)}
      </h3>

      <div className="space-y-2">
        {liveBreaks ? (
          <>
            {/* Keep the width of empty classes so ticks still mark the same boundaries. */}
            <div className="flex items-center h-4" aria-hidden="true">
              {colors.map((color, index) => {
                const empty = counts?.[index] === 0;
                const format = (edge: number) => formatLegendValue(liveBreaks[edge], selectedMetric);
                let range = `below ${format(0)}`;
                if (index === liveBreaks.length) range = `${format(index - 1)} and above`;
                else if (index > 0) range = `${format(index - 1)} to ${format(index)}`;
                return (
                  <div
                    key={color + index}
                    className={`flex-1 first:rounded-l-sm last:rounded-r-sm ${empty ? "h-1" : "h-4"}`}
                    style={{ background: color }}
                    title={empty ? `${range} — no ZIP codes` : range}
                  />
                );
              })}
            </div>
            {ticks}
          </>
        ) : (
          <div
            className="h-4 rounded-sm border border-border"
            style={{ background: gradient }}
            aria-hidden="true"
          />
        )}

        {noData}
        {emptyCount > 0 && (
          <p className="text-xs leading-snug text-muted-foreground">
            {emptyCount === 1 ? "One class holds" : `${emptyCount} classes hold`} no ZIP
            codes, drawn thin above. Ties in the data collapse the class.
          </p>
        )}
      </div>

      <div className="mt-2.5 pt-2.5 border-t border-border/60 space-y-2">
        {toggles}
        {outlierKey}
        {reliability && (
          <p className="text-xs leading-snug text-muted-foreground pt-0.5">
            <Link
              to={`/methodology/${search}`}
              className="underline underline-offset-2 hover:text-foreground"
            >
              Methodology
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}

function ToggleRow({
  id, checked, onChange, label, help, mobile,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  help: string;
  mobile: boolean;
}) {
  const input = (
    <input type="checkbox" id={mobile ? undefined : id} checked={checked}
      onChange={event => onChange(event.target.checked)}
      className={mobile ? "h-5 w-5 shrink-0 accent-primary" : "h-4 w-4 shrink-0 cursor-pointer accent-primary"}
    />
  );
  if (mobile) {
    return (
      <label className="flex items-center gap-2 cursor-pointer select-none">
        {input}
        <span className="text-xs font-medium leading-snug text-muted-foreground">
          {label}
        </span>
      </label>
    );
  }
  return (
    <div className="flex items-center gap-2">
      {input}
      <label
        htmlFor={id}
        className="text-xs font-medium leading-none cursor-pointer select-none text-muted-foreground hover:text-foreground transition-colors"
      >
        {label}
      </label>
      <Tooltip.Provider>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button type="button" aria-label={`About ${label}`}
              className="shrink-0 rounded-full text-muted-foreground/70 cursor-help focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </Tooltip.Trigger>
          <Tooltip.Content sideOffset={4} className={TOOLTIP_CLASS} side="top">
            <p className="w-[240px] text-xs leading-snug">{help}</p>
          </Tooltip.Content>
        </Tooltip.Root>
      </Tooltip.Provider>
    </div>
  );
}

function OutlierKey({ color, label }: { color: string; label: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span
        className="inline-block h-2.5 w-2.5 rounded-full border border-white shadow-[0_0_0_1px_rgba(0,0,0,0.25)]"
        style={{ background: color }}
        aria-hidden="true"
      />
      <span>{label}</span>
    </div>
  );
}
