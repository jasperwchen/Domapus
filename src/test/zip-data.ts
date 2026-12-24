import type { ZipData } from "@/components/dashboard/map/types";
import { PACK_COLUMNS } from "@/lib/snapshot-packs";
import { WIRE_OF } from "@/lib/zip-table";

const fieldOf = Object.fromEntries(Object.entries(WIRE_OF).map(([field, wire]) => [wire, field]));
const blank = Object.fromEntries(
  Object.values(PACK_COLUMNS).flat().map(wire => [fieldOf[wire] ?? wire, null]),
);

export function makeZip(overrides: Partial<ZipData>): ZipData {
  return { ...blank, zipCode: "", period_end: null, ...overrides } as ZipData;
}
