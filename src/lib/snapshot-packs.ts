import type { SnapshotPackPayload, SnapshotPayload } from "./snapshot.ts";

export const PACK_COLUMNS: Record<string, readonly string[]> = {
  core: ["st", "ci", "co", "me", "lat", "lng", "bw", "bs", "be", "bn", "cov", "rel", "lisa"],
  zhvi: ["zhvi", "zhvi_yoy", "zhvi_mom"],
  median_sale_price: ["msp", "msp_yoy", "msp_rse", "hs_yoy"],
  median_ppsf: ["ppsf", "ppsf_yoy"],
  homes_sold: ["hs", "hs_yoy"],
  active_listings: ["al", "al_yoy"],
  median_dom: ["dom", "dom_yoy_d", "dom_rse", "hs_yoy"],
  sold_above_list: ["abv", "abv_yoy"],
  months_of_supply: ["mos", "mos_yoy_m"],
  detail: ["mlp", "lppsf", "ps", "nl", "inv", "s2l", "om2",
    "mlp_yoy", "lppsf_yoy", "ps_yoy", "nl_yoy", "inv_yoy", "s2l_yoy", "om2_yoy"],
};

const DROPPED = ["f_h12", "f_sigma", "f_tier"];

export function cutSnapshotPacks(snapshot: SnapshotPayload): Record<string, SnapshotPayload | SnapshotPackPayload> {
  const { d, z, f, scales, dicts, format, version, release_id, built_utc,
    period_end, null_sentinel, ...coreHeader } = snapshot;
  if (!release_id) throw new Error("Snapshot packs require a release ID");

  const covered = new Set([...Object.values(PACK_COLUMNS).flat(), ...DROPPED]);
  for (const column of f) {
    if (!covered.delete(column)) {
      throw new Error(`Snapshot column "${column}" is unassigned or duplicated. Assign it once to core, a metric pack, or detail.`);
    }
  }
  if (covered.size) throw new Error(`Snapshot packs expect missing columns: ${[...covered].join(", ")}`);

  // Metro search ranks by homes sold even before the homes-sold pack arrives.
  const metros = dicts.me;
  const data = Object.fromEntries(f.map((column, index) => [column, d[index]]));
  const metroCodes = data.me;
  const sales = data.hs;
  const totals = Array<number>(metros.length).fill(0);
  for (let row = 0; row < z.length; row++) {
    const code = metroCodes[row];
    if (code >= 0 && sales[row] !== null_sentinel) totals[code] += sales[row] / (scales.hs ?? 1);
  }
  const metro_order = metros.map((_, code) => code)
    .sort((a, b) => totals[b] - totals[a] || metros[a].localeCompare(metros[b]))
    .map(code => metros[code]);

  const common = { format, version, release_id, built_utc, period_end, null_sentinel };
  return Object.fromEntries(Object.entries(PACK_COLUMNS).map(([name, columns]) => {
    const pick = <T>(source: Record<string, T>) => Object.fromEntries(
      columns.filter(column => Object.prototype.hasOwnProperty.call(source, column)).map(column => [column, source[column]]),
    );
    const pack = {
      ...common, scales: pick(scales), dicts: pick(dicts), f: [...columns],
      d: columns.map(column => data[column]),
    };
    return [name, name === "core"
      ? { ...pack, ...coreHeader, z, metro_order }
      : { ...pack, n: z.length }];
  }));
}
