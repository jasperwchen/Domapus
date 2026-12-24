// Full-extent auto-scale must reproduce the published national breaks.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { areaBreaks, fitBreaks } from "../classing";
import { makeZip } from "@/test/zip-data";
import { CLASSES } from "../choropleth";
import { PAINTED_METRICS } from "../metrics";
import { WIRE_OF } from "../zip-table";

const dataDir = resolve(__dirname, "../../../public/data");
const manifest = JSON.parse(readFileSync(resolve(dataDir, "manifest.json"), "utf8"));
const snapshot = JSON.parse(readFileSync(resolve(dataDir, "zip-data.json"), "utf8"));

/** The break population for `metric`, exactly as `pipeline/classify.py` cuts it. */
function breakPopulation(metric: string, gate: string | null): number[] {
  const sentinel = snapshot.null_sentinel;
  const read = (name: string) => {
    const j = snapshot.f.indexOf(name);
    return { col: snapshot.d[j] as number[], scale: snapshot.scales[name] ?? 1 };
  };
  const value = read(WIRE_OF[metric] ?? metric);
  const rel = read("rel");

  const out: number[] = [];
  for (let i = 0; i < value.col.length; i++) {
    if (value.col[i] === sentinel) continue;
    if (gate !== "all_reporting" && (rel.col[i] === sentinel || rel.col[i] / rel.scale < 1)) continue;
    out.push(value.col[i] / value.scale);
  }
  return out;
}

// Deploy gate: publish matching paint tables before merging a ramp-size change.
const generationsAgree = manifest.classes === CLASSES;

describe("the published data and this build are the same generation", () => {
  it(`manifest declares ${manifest.classes} classes and the ramp has ${CLASSES}`, () => {
    expect(manifest.classes, "run the pipeline before merging a class-count change")
      .toBe(CLASSES);
  });
});

describe.skipIf(!generationsAgree)("fitBreaks reproduces the pipeline", () => {
  const recomputable = Object.entries(manifest.classing as Record<string, {
    scheme: string; breaks: number[]; break_gate?: string | null;
  }>).filter(([metric]) => metric in PAINTED_METRICS
      && snapshot.f.includes(WIRE_OF[metric] ?? metric));

  it("covers every recomputable painted metric", () => {
    expect(recomputable.length).toBeGreaterThanOrEqual(8);
  });

  it.each(recomputable)("%s matches published breaks", (metric, spec) => {
    const fitted = fitBreaks(spec.scheme, breakPopulation(metric, spec.break_gate ?? null));
    expect(fitted).not.toBeNull();
    expect(fitted).toEqual(spec.breaks);
  });
});

describe("fitBreaks refuses rather than guesses", () => {
  const sample = Array.from({ length: 500 }, (_, i) => i + 1);

  it.each([
    ["headroom_v3", sample],
    ["quantile", [1, 2, 3]],
    ["quantile", Array(50).fill(7)],
    ["log_equal_p1_p99", Array(50).fill(7)],
  ])("rejects an unsupported scheme or inadequate %s sample", (scheme, values) => {
    expect(fitBreaks(scheme, values)).toBeNull();
  });

  it("keeps tied quantile edges, as the pipeline does, instead of falling back", () => {
    const counts = [...Array(160).fill(1), ...Array.from({ length: 840 }, (_, i) => 2 + i)];
    const edges = fitBreaks("quantile", counts)!;
    expect(edges).toHaveLength(CLASSES - 1);
    expect(edges[0]).toBe(edges[1]);
    for (let i = 1; i < edges.length; i++) expect(edges[i]).toBeGreaterThanOrEqual(edges[i - 1]);
  });

  it("emits CLASSES - 1 strictly increasing edges when it does cut", () => {
    const edges = fitBreaks("log_equal_p1_p99", sample)!;
    expect(edges).toHaveLength(CLASSES - 1);
    for (let i = 1; i < edges.length; i++) expect(edges[i]).toBeGreaterThan(edges[i - 1]);
  });
});

describe("areaBreaks (the export's state or metro scale)", () => {
  // 30 ZIPs with enough sales to rank, and 10 thin ones at 5M that would own the top of any
  // cut they were allowed to vote in.
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => makeZip({ zhvi: 200_000 + i * 10_000, rel: 2 })),
    ...Array.from({ length: 10 }, () => makeZip({ zhvi: 5_000_000, rel: 0 })),
  ];

  it.each(["rankable", "all_reporting"])("uses the %s break population", gate => {
    const reporting = gate === "all_reporting" ? rows : rows.filter(r => (r.rel ?? 0) >= 1);
    expect(areaBreaks(rows, "zhvi", { scheme: "quantile", break_gate: gate }))
      .toEqual(fitBreaks("quantile", reporting.map(r => r.zhvi as number)));
  });

  it.each([
    [rows.slice(0, 5), "quantile"],
    [rows, "equal_interval_0_100"],
  ])("gives up on a small area or fixed scale", (sample, scheme) => {
    expect(areaBreaks(sample, "zhvi", { scheme, break_gate: "rankable" })).toBeNull();
  });
});
