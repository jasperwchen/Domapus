import type { ZipData } from "@/components/dashboard/map/types";

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function uncertaintyFor(zip: ZipData, metric: string): number | null {
  if (metric === "median_sale_price" && num(zip.msp_rse)) return zip.msp_rse;
  if (metric === "median_dom" && num(zip.dom_rse)) return zip.dom_rse;
  return null;
}

function noiseBand(a: number, b: number, band: number) {
  return a > 0 && b > 0 && Math.abs(Math.log(b / a)) < band ? band : null;
}

export function yoyNoise(zip: ZipData, metric: string): number | null {
  const rse = uncertaintyFor(zip, metric);
  const now = zip[metric as keyof ZipData];
  const yoy = zip[`${metric}_yoy` as keyof ZipData];
  if (rse === null || !num(now) || !num(yoy)) return null;
  const then = metric === "median_dom" ? now - yoy : now / (1 + yoy / 100);
  // Last year's sample size was sales / (1 + growth). Assume equal samples if unknown.
  const hs = zip.homes_sold_yoy;
  const growth = num(hs) && hs > -100 ? hs / 100 : 0;
  return noiseBand(then, now, 2 * rse * Math.sqrt(2 + growth));
}

export function differenceNoise(a: ZipData, b: ZipData, metric: string): number | null {
  const ra = uncertaintyFor(a, metric);
  const rb = uncertaintyFor(b, metric);
  const va = a[metric as keyof ZipData];
  const vb = b[metric as keyof ZipData];
  if (ra === null || rb === null || !num(va) || !num(vb)) return null;
  return noiseBand(va, vb, 2 * Math.sqrt(ra * ra + rb * rb));
}

export const noiseNote = (band: number) => `within sampling noise (±${(band * 100).toFixed(1)}%)`;
