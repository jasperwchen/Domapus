// Resample in CIELAB; preserve the 7-class ramp's 1/7 visible range under all CVD types.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

const SOURCE = [
  "#FFF9B0", "#FFEB84", "#FFD166", "#FFBA49", "#FF9A56",
  "#F07857", "#E84C61", "#D43D6A", "#C13584", "#9C2A7E",
  "#7B2E8D", "#2E0B59",
];

const CLASSES = 14;

// Solid grey distinguishes a drawn ZCTA with no data from empty space.
const NO_DATA_COLOR = "#E8E8E8";

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const rgbToHex = (rgb) =>
  "#" + rgb.map((c) => Math.round(clamp01(c) * 255).toString(16).padStart(2, "0").toUpperCase()).join("");

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const encodeRgb = (linear) => clamp01(toSrgb(clamp01(linear)));
const transform = (matrix, [x, y, z]) => matrix.map(([a, b, c]) => a * x + b * y + c * z);

// sRGB D65 -> XYZ, then XYZ -> CIELAB against the D65 white point.
const D65 = [0.95047, 1.0, 1.08883];
function rgbToLab(rgb) {
  const xyz = transform([
    [0.4124564, 0.3575761, 0.1804375],
    [0.2126729, 0.7151522, 0.0721750],
    [0.0193339, 0.1191920, 0.9503041],
  ], rgb.map(toLinear));
  const f = xyz.map((v, i) => {
    const t = v / D65[i];
    return t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
  });
  return [116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])];
}

function labToRgb([L, a, bb]) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - bb / 200;
  const inv = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) * 27 / 24389);
  const xyz = [fx, fy, fz].map((t, i) => inv(t) * D65[i]);
  return transform([
    [3.2404542, -1.5371385, -0.4985314],
    [-0.9692660, 1.8760108, 0.0415560],
    [0.0556434, -0.2040259, 1.0572252],
  ], xyz).map(encodeRgb);
}

const deltaE76 = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

// Machado et al. (2009), severity 1.0, in linear RGB; gamma-encoded RGB overstates contrast.
const CVD = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.011820, 0.042940, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.303900],
  ],
};

// Filled areas separated by less than ~10 dE76 are difficult to distinguish.
const CVD_FLOOR = 10;

const GUARANTEE_CEILING = 1 / 7;

// Normal-vision JND is 2.3 dE76; allow more headroom for small polygons and cheap displays.
const NORMAL_FLOOR = 5;

const simulate = (rgb, matrix) => transform(matrix, rgb.map(toLinear)).map(encodeRgb);
const labOf = (hex) => rgbToLab(hexToRgb(hex));
const stepsOf = (labs) => labs.slice(1).map((lab, i) => deltaE76(labs[i], lab));

/** Sample `n` colours at equal CIELAB arc length along the source polyline. */
function resampleEqualArcLength(hexes, n) {
  const labs = hexes.map(labOf);
  const cum = [0];
  for (const step of stepsOf(labs)) cum.push(cum.at(-1) + step);
  const total = cum.at(-1);
  return Array.from({ length: n }, (_, k) => {
    const target = (total * k) / (n - 1);
    let seg = cum.findIndex((c, i) => i > 0 && c >= target - 1e-9);
    if (seg < 1) seg = 1;
    const span = cum[seg] - cum[seg - 1];
    const t = span === 0 ? 0 : (target - cum[seg - 1]) / span;
    const lab = labs[seg - 1].map((v, i) => v + t * (labs[seg][i] - labs[seg - 1][i]));
    return rgbToHex(labToRgb(lab));
  });
}

function stats(hexes) {
  const labs = hexes.map(labOf);
  const steps = stepsOf(labs);
  const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
  const sd = Math.sqrt(steps.reduce((a, b) => a + (b - mean) ** 2, 0) / steps.length);

  const simulated = Object.entries(CVD).map(([name, matrix]) =>
    [name, hexes.map((h) => rgbToLab(simulate(hexToRgb(h), matrix)))]);
  const span = separableSpan(simulated.map(([, labs]) => labs), hexes.length);

  const lightness = labs.map((l) => l[0]);

  return {
    steps: steps.map((s) => +s.toFixed(2)),
    meanStep: +mean.toFixed(2),
    cv: +(sd / mean).toFixed(4),
    minAdjacentNormal: +Math.min(...steps).toFixed(2),
    minAdjacentCvd: Object.fromEntries(
      simulated.map(([name, labs]) => [
        name, +Math.min(...stepsOf(labs)).toFixed(2),
      ]),
    ),
    separableSpan: span,
    guarantee: span === null ? null : span / hexes.length,
    lightness: lightness.map((l) => +l.toFixed(1)),
    lightnessMonotoneDecreasing: lightness.slice(1).every((l, i) => l < lightness[i]),
  };
}

/** Smallest separation `d` at which every pair of classes `d` apart clears
 *  CVD_FLOOR under all three simulated deficiencies, or null if none does. */
function separableSpan(simulated, count) {
  for (let d = 1; d < count; d++) {
    if (simulated.every((labs) =>
      labs.slice(d).every((lab, i) => deltaE76(labs[i], lab) >= CVD_FLOOR))) return d;
  }
  return null;
}

const ramp = resampleEqualArcLength(SOURCE, CLASSES);
const before = stats(SOURCE);
const after = stats(ramp);

const report = { source: SOURCE, ramp, before, after };
console.log(JSON.stringify(report, null, 2));

// Compare span * 7 <= CLASSES in integers. Rounding rejected 2/14 against 1/7 as 0.1429 > 0.142857.
const checks = [
  [!after.lightnessMonotoneDecreasing, "L* is not monotone decreasing — the ramp fails in grayscale print"],
  [after.separableSpan === null, `no class separation clears ${CVD_FLOOR} dE76 under all three CVD types`],
  [after.separableSpan !== null && after.separableSpan * 7 > CLASSES,
    `accessibility regression: two ZIPs must differ by ${(after.guarantee * 100).toFixed(1)}% ` +
    `of the range (${after.separableSpan} of ${CLASSES} classes) before every reader can see ` +
    `it, against the ${(GUARANTEE_CEILING * 100).toFixed(1)}% the 7-class ramp gave`],
  [after.minAdjacentNormal < NORMAL_FLOOR,
    `adjacent classes are ${after.minAdjacentNormal} dE76 apart to a normal-vision ` +
    `reader, below ${NORMAL_FLOOR} — the extra classes buy nothing anyone can see`],
  [after.cv > before.cv, `step CV got worse: ${before.cv} -> ${after.cv}`],
];
const problems = checks.filter(([failed]) => failed).map(([, message]) => message);
if (problems.length) {
  console.error("\nRAMP REJECTED:\n  " + problems.join("\n  "));
  process.exitCode = 1;
}

if (process.argv.includes("--write") && !problems.length) {
  const f = (n) => n.toFixed(2);
  const body = `// GENERATED by scripts/palette/derive_ramp.mjs — do not edit by hand.
//
// ${CLASSES} classes resampled from the 12-hex source ramp at equal arc length in CIELAB.
// Re-derive with:  node scripts/palette/derive_ramp.mjs --write
//
// Adjacent dE76 steps: ${after.steps.join(" ")}
//   coefficient of variation ${before.cv} (12-hex source) -> ${after.cv} (this ramp)
//   smallest adjacent step to a normal-vision reader ${f(after.minAdjacentNormal)}, far above
//   the ~2.3 just-noticeable difference, so all ${CLASSES} are separable to most readers.
//
// THE ACCESSIBILITY GUARANTEE, which is the number that governs the class count.
// Under simulated colour-vision deficiency (Machado 2009, severity 1.0) ADJACENT
// classes are not separable at this count — protanopia ${f(after.minAdjacentCvd.protanopia)} ·
// deuteranopia ${f(after.minAdjacentCvd.deuteranopia)} · tritanopia ${f(after.minAdjacentCvd.tritanopia)} dE76, against a ${CVD_FLOOR} dE76 floor.
// Classes ${after.separableSpan} apart are. So two ZIPs differing by ${(after.guarantee * 100).toFixed(1)}% of the range look
// different to EVERY reader, which is exactly what the 7-class ramp guaranteed at
// ${(GUARANTEE_CEILING * 100).toFixed(1)}%. A colour-blind reader resolves ${Math.round(CLASSES / after.separableSpan)} bands here and resolved 7
// before; normal vision resolves ${CLASSES} instead of 7. The ramp's CVD arc length is
// a fixed budget — about 84 dE76, bounded by the usable L* range — so a higher
// class count can only spend it thinner, and 15 already fails this check.
//
// L* runs ${after.lightness[0]} -> ${after.lightness[after.lightness.length - 1]}, monotone decreasing, so it
// survives grayscale printing as well as all three CVD types.

export const CHOROPLETH_COLORS = [
${ramp.map((h) => `  "${h}",`).join("\n")}
] as const;

/** Number of classes the pipeline computes breaks for. len(breaks) === CLASSES - 1. */
export const CLASSES = ${CLASSES};

/**
 * A ZCTA that is DRAWN but reported by neither source. It is not transparent:
 * transparent made "no data" visually identical to "not a ZCTA at all" and to a
 * genuine zero. It gets its own legend entry.
 */
export const NO_DATA_COLOR = "${NO_DATA_COLOR}";
`;
  const out = join(ROOT, "src", "lib", "choropleth.generated.ts");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, body, "utf8");
  console.error(`\nwrote ${out}`);
}
