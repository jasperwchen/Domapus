import { expect, it } from "vitest";
import { stalePeriod } from "../data-dates";

const release = {
  last_updated_utc: "2026-09-20T02:35:22Z",
  period_end: "2026-08-31",
  zhvi_period_end: "2026-08-31",
};

const late = { ...release, last_updated_utc: "2026-10-20T00:00:00Z", zhvi_period_end: "2026-09-30" };
const unknown = { last_updated_utc: null, period_end: null, zhvi_period_end: null };

it.each([
  ["recent release", release, new Date("2026-09-21"), null],
  ["next release still due", release, new Date("2026-10-18"), null],
  ["missed monthly release", release, new Date("2026-11-10"), "2026-08-31"],
  ["pipeline published stale data", late, new Date("2026-10-21"), "2026-08-31"],
  ["unknown periods", unknown, undefined, null],
] as const)("reports the stale period for %s", (_case, dates, now, expected) => {
  expect(stalePeriod(dates, now)).toBe(expected);
});
