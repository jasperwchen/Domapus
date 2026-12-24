import { trackError } from "@/lib/analytics";

export function reportMapError(
  err: unknown, category: string, fallback: string, message: string, level: "error" | "warn" = "error",
) {
  console[level](message, err);
  trackError(category, err instanceof Error ? err.message : fallback);
}
