import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PAINTED_METRICS, type MetricKey } from "@/lib/metrics";

export type MetricType = MetricKey;

// Correlated Redfin metrics (counts rho 0.91-0.99) would repeat the map.
export const PAINTED_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(PAINTED_METRICS).map(([key, info]) => [key, info.label])
);

interface MetricSelectorProps {
  selectedMetric: MetricType;
  onMetricChange: (metric: MetricType) => void;
  onOpen?: () => void;
}

export function MetricSelector({ selectedMetric, onMetricChange, onOpen }: MetricSelectorProps) {
  return (
    <div className="flex items-center gap-1 min-w-0">
      <label className="text-xs font-medium text-dashboard-text-secondary whitespace-nowrap hidden 2xl:block">
        Metric:
      </label>
      <Select value={selectedMetric} onValueChange={metric => onMetricChange(metric as MetricType)}
        onOpenChange={(open) => {
          if (open) onOpen?.();
        }}>
        <SelectTrigger
          // Full width on the mobile row; fixed in the desktop header, which is crowded.
          className="w-full md:w-36 lg:w-[222px] h-9 text-sm px-3 justify-between shrink-0"
          aria-label="Select visualization metric"
        >
          <div className="flex-1 text-left truncate pr-2">
            <SelectValue placeholder="Select a metric" />
          </div>
        </SelectTrigger>
        <SelectContent className="z-[9999]">
          {Object.entries(PAINTED_LABELS).map(([key, label]) => (
            <SelectItem key={key} value={key}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
