import { formatMetricValue, type FormatType } from "./map/utils";

export function MetricSkeleton() {
  return <span role="status" aria-label="Loading metric" className="inline-block h-3 w-10 animate-pulse rounded-md bg-muted/40" />;
}

export function MetricValue({ value, format }: { value: number | null | undefined; format: FormatType }) {
  return value === undefined ? <MetricSkeleton /> : formatMetricValue(value, format);
}
