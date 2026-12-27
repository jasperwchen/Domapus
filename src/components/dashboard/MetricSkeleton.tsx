import { CircleAlert } from "lucide-react";
import { ODD_NOTE } from "@/lib/change-noise";
import { formatMetricValue, type FormatType } from "./map/utils";

export function MetricSkeleton() {
  return <span role="status" aria-label="Loading metric" className="inline-block h-3 w-10 animate-pulse rounded-md bg-muted/40" />;
}

export function MetricValue({ value, format, odd = null }: {
  value: number | null | undefined; format: FormatType; odd?: number | null;
}) {
  if (value === undefined) return <MetricSkeleton />;
  if (value === null && odd !== null) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground" title={ODD_NOTE}>
        {formatMetricValue(odd, format)}
        <CircleAlert className="h-[0.85em] w-[0.85em] shrink-0" aria-label={ODD_NOTE} />
      </span>
    );
  }
  return formatMetricValue(value, format);
}
