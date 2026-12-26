"""Local Moran's I with KNN weights (ZCTA islands lack contiguity neighbours)."""

import logging

import numpy as np
from scipy.spatial import cKDTree

from . import noise
from .contracts import PipelineError

log = logging.getLogger(__name__)

# Ungated, 79.7% of price islands had fewer than 10 sales.
K_SHIPPED = 8
# About 30 miles. A ZIP whose 8th neighbour is farther has no local market to stand out from:
# Pahoa, HI was once compared across 228 km.
MAX_NEIGHBOUR_KM = 50
K_REPORTED = (4, 8, 16, 32)   # global I is k-dependent; quoting one number is meaningless
NPERM = 999
FDR_Q = 0.05
EARTH_R = 6371.0

# 0 = not significant. The four signed classes are the standard quadrants.
CLASS_NAMES = {0: "ns", 1: "HH", 2: "LL", 3: "LH", 4: "HL"}


def _project(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Chord distance preserves great-circle neighbour order, unlike planar distance."""
    # A flat projection near 38N scaled east-west distances by about 1.6x in Alaska and 0.87x in Florida.
    lo, la = np.deg2rad(lon), np.deg2rad(lat)
    return EARTH_R * np.c_[np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)]


def _chord_to_km(chord: np.ndarray) -> np.ndarray:
    return 2.0 * EARTH_R * np.arcsin(np.clip(chord / (2.0 * EARTH_R), 0.0, 1.0))


def _draw_distinct(rng: np.random.Generator, n: int, k: int) -> np.ndarray:
    """[n x k] indices into 0..n-1, each row k distinct values none equal to its own row."""
    idx = np.arange(n)[:, None]
    samp = rng.integers(0, n - 1, size=(n, k))
    samp += samp >= idx
    while True:
        s = np.sort(samp, axis=1)
        dup = (s[:, 1:] == s[:, :-1]).any(axis=1)
        if not dup.any():
            return samp
        redo = rng.integers(0, n - 1, size=(int(dup.sum()), k))
        redo += redo >= idx[dup]
        samp[dup] = redo


def benjamini_hochberg(p: np.ndarray, q: float) -> np.ndarray:
    """Step-up FDR assumes positive regression dependency under spatial dependence."""
    n = p.size
    order = np.argsort(p)
    ranked = p[order]
    thresh = q * np.arange(1, n + 1) / n
    passed = np.where(ranked <= thresh)[0]
    out = np.zeros(n, dtype=bool)
    if passed.size:
        out[order[: passed[-1] + 1]] = True
    return out


def local_moran(v: np.ndarray, nb: np.ndarray, tested: np.ndarray, nperm: int = NPERM,
                q: float = FDR_Q, seed: int = 0) -> dict:
    """v: [Z] values ALREADY filtered to eligible ZIPs; nb: [Z x k] neighbour indices, self excluded.
    tested: which ZIPs get a verdict. The rest still count as neighbours."""
    k = nb.shape[1]
    z = (v - v.mean()) / v.std(ddof=0)
    lag = z[nb].mean(1)                                # row-standardised, w_ij = 1/k
    Ii = z * lag

    # Conditional permutation: k distinct neighbours from the other n-1 points, self held fixed.
    rng = np.random.default_rng(seed)
    n = z.size
    ge = np.zeros(n, dtype=np.int32)
    for _ in range(nperm):
        samp = _draw_distinct(rng, n, k)
        ge += np.abs(z * z[samp].mean(1)) >= np.abs(Ii)

    p = (ge + 1) / (nperm + 1)
    sig = np.zeros(n, dtype=bool)
    sig[tested] = benjamini_hochberg(p[tested], q)
    cls = np.where(
        sig,
        np.where(z > 0, np.where(lag > 0, 1, 4), np.where(lag > 0, 3, 2)),
        0,
    ).astype(np.int8)
    return {"I": Ii, "p": p, "cls": cls, "global_I": float((z * lag).mean())}


def _apply_hysteresis(cls: np.ndarray, zips: list[str], previous: dict | None,
                      previously_held: set[str] | None) -> tuple[np.ndarray, list[str]]:
    """Hold significant classes for one release only; unknown hold history disables holds."""
    if not previous or previously_held is None:
        return cls, []
    held = []
    for i, zip_code in enumerate(zips):
        was = previous.get(zip_code)
        if was and cls[i] == 0 and zip_code not in previously_held:
            cls[i] = was
            held.append(zip_code)
    return cls, held


def hysteresis_inputs(live_lisa: dict, live_held: list[str] | None,
                      live_period: str | None, period: str) -> tuple[dict, set[str] | None]:
    """A same-period rebuild replays the live holds so they do not expire early."""
    if live_period == period:
        if live_held is None:
            return {}, None
        return {z: live_lisa[z] for z in live_held if live_lisa.get(z)}, set()
    return live_lisa, set(live_held) if live_held is not None else None


def run(records: dict, previous: dict | None = None,
        previously_held: set[str] | None = None) -> dict:
    eligible = [
        (z, r) for z, r in records.items()
        if noise.rankable(r) and r.get("median_sale_price") and r.get("lat") is not None
        and r.get("lng") is not None
    ]
    if len(eligible) <= max(K_REPORTED):
        raise PipelineError(
            f"spatial: only {len(eligible)} rankable ZIPs with a price and a "
            f"location; cannot build a k = {max(K_REPORTED)} graph"
        )

    zips = [z for z, _ in eligible]
    v = np.log(np.array([r["median_sale_price"] for _, r in eligible], dtype=float))
    lon = np.array([r["lng"] for _, r in eligible], dtype=float)
    lat = np.array([r["lat"] for _, r in eligible], dtype=float)

    # One KNN query at the widest k serves the shipped graph, every reported k and
    # the 8th-neighbour distance. Column 0 is the point itself.
    pts = _project(lon, lat)
    dist, idx = cKDTree(pts).query(pts, k=max(K_REPORTED) + 1)

    d8 = _chord_to_km(dist[:, K_SHIPPED])
    near = d8 <= MAX_NEIGHBOUR_KM
    result = local_moran(v, idx[:, 1:K_SHIPPED + 1], near)
    # Counted before the holds, which are last month's verdicts.
    significant = int((result["cls"] != 0).sum())
    tested_zips = [z for z, ok in zip(zips, near, strict=True) if ok]
    cls, held = _apply_hysteresis(result["cls"][near], tested_zips, previous, previously_held)

    for rec in records.values():
        rec["lisa"] = None
    counts = dict.fromkeys(CLASS_NAMES.values(), 0)
    # Median sales per class reveals any remaining low-sample bias.
    sales = {name: [] for name in CLASS_NAMES.values()}
    for zip_code, code in zip(tested_zips, cls, strict=True):
        rec = records[zip_code]
        rec["lisa"] = int(code)
        name = CLASS_NAMES[int(code)]
        counts[name] += 1
        n = rec.get("homes_sold")
        if n:
            sales[name].append(n)
    median_n = {name: int(np.median(ns)) if ns else None for name, ns in sales.items()}

    # k-dependence, reported in full because "I = 0.66" without the weights is
    # meaningless.
    z = (v - v.mean()) / v.std(ddof=0)
    moran = {str(k): round(float((z * z[idx[:, 1:k + 1]].mean(1)).mean()), 4) for k in K_REPORTED}

    # Bonferroni at about 9,500 ZIPs would need about 190,000 permutations, so use BH FDR.
    bonferroni = FDR_Q / len(tested_zips)
    report = {
        "gated": True,
        "gate": "rel >= 1 (rse < 10%)",
        "n": len(tested_zips),
        "max_neighbour_km": MAX_NEIGHBOUR_KM,
        "too_far_zips": len(zips) - len(tested_zips),
        "k_shipped": K_SHIPPED,
        "permutations": NPERM,
        "fdr_q": FDR_Q,
        "moran_I_by_k": moran,
        "class_counts": counts,
        "lisa_median_n_by_class": median_n,
        "bh_significant": significant,
        "raw_p_below_05": int((result["p"][near] < 0.05).sum()),
        "hysteresis_held": len(held),
        # Next release reads this back: a ZIP held once is not eligible to be held again.
        "held": sorted(held),
        "median_8th_neighbour_km": round(float(np.median(d8[near])), 2),
        "bonferroni_threshold": bonferroni,
        "bonferroni_attainable": bonferroni >= 1.0 / (NPERM + 1),
        "permutations_for_bonferroni": int(np.ceil(1.0 / bonferroni)) - 1,
    }
    log.info(
        "LISA (gated, n = %s): I@k8 = %s, %s significant after BH; classes %s; "
        "median 8th-neighbour %.1f km",
        f"{len(tested_zips):,}", moran["8"], f"{report['bh_significant']:,}", counts,
        report["median_8th_neighbour_km"],
    )
    return report
