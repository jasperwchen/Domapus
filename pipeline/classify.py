"""Class breaks shared by map, legend and export; 14 classes measured by derive_ramp.mjs."""

import logging
from itertools import pairwise

import numpy as np

from . import noise
from .contracts import PipelineError

log = logging.getLogger(__name__)

CLASSES = 14
EDGES = CLASSES - 1  # 13 boundary values

# The order defines the published legends; only painted columns have breaks.
SCHEMES = {
    "zhvi": "log_equal_p1_p99",
    "median_sale_price": "log_equal_p1_p99",
    "median_ppsf": "log_equal_p1_p99",

    "homes_sold": "quantile",
    "active_listings": "quantile",
    "median_dom": "quantile",

    # A share bounded at [0, 100]. A 100-anchored grid never reached the data (2026-07:
    # 65.6% of ZIPs in one class). 29.3% report exactly 0.0, which no scheme can split.
    "sold_above_list": "equal_interval_0_100",
    "months_of_supply": "quantile",
}
PAINTED = tuple(SCHEMES)

# Gating exact counts by sales volume pushed 68% of ZIPs into the lowest sales class.
COUNT_METRICS = frozenset({
    "homes_sold", "active_listings", "pending_sales", "new_listings", "inventory",
})


def _quantile_breaks(v: np.ndarray) -> list[float]:
    return [float(np.percentile(v, 100.0 * (i + 1) / CLASSES)) for i in range(EDGES)]


def _log_equal_breaks(v: np.ndarray) -> list[float]:
    pos = v[v > 0]
    if pos.size == 0:
        raise PipelineError("classify: log scheme needs positive values")
    lo, hi = np.log10(np.percentile(pos, 1)), np.log10(np.percentile(pos, 99))
    if not hi > lo:
        raise PipelineError(f"classify: degenerate log anchors p1={lo} p99={hi}")
    step = (hi - lo) / CLASSES
    return [float(10 ** (lo + step * (i + 1))) for i in range(EDGES)]


def _equal_interval_0_100_breaks() -> list[float]:
    return [round(100.0 * (i + 1) / CLASSES, 4) for i in range(EDGES)]


def class_of(value, breaks) -> int:
    k = 0
    while k < len(breaks) and value >= breaks[k]:
        k += 1
    return k


def compute(records: dict) -> dict:
    rankable = [r for r in records.values() if noise.rankable(r)]
    if not rankable:
        raise PipelineError(
            "classify: no rankable ZIPs. `noise.measure()` must run before this — "
            "`rel` is what gates the break population."
        )

    classing: dict[str, dict] = {}

    for metric in PAINTED:
        scheme = SCHEMES[metric]

        all_reporting = metric in COUNT_METRICS
        population = records.values() if all_reporting else rankable
        sample = np.array([r[metric] for r in population if r.get(metric) is not None], dtype=float)
        if sample.size < CLASSES:
            raise PipelineError(
                f"classify: {metric} has only {sample.size} value(s) in its break "
                f"population; cannot cut {CLASSES} classes"
            )
        if scheme == "quantile":
            edges = _quantile_breaks(sample)
        elif scheme == "log_equal_p1_p99":
            edges = _log_equal_breaks(sample)
        elif scheme == "equal_interval_0_100":
            edges = _equal_interval_0_100_breaks()
        else:
            raise PipelineError(f"classify: unknown scheme {scheme!r} for {metric}")
        break_n = int(sample.size)

        edges = [round(e, 4) for e in edges]
        if len(edges) != EDGES:
            raise PipelineError(f"classify: {metric} produced {len(edges)} edges, expected {EDGES}")
        # Repeated sale counts can leave a real empty quantile class. Other schemes stay strict.
        if scheme == "quantile":
            bad = any(a > b for a, b in pairwise(edges)) or edges[0] == edges[-1]
        else:
            bad = any(a >= b for a, b in pairwise(edges))
        if bad:
            raise PipelineError(
                f"classify: {metric} breaks are out of order or all equal: {edges}. "
                f"The distribution is too degenerate for {CLASSES} classes."
            )

        values = sample if all_reporting else np.array(
            [r[metric] for r in records.values() if r.get(metric) is not None], dtype=float
        )
        classes = np.searchsorted(edges, values, side="right")
        counts = np.bincount(classes, minlength=CLASSES).tolist()
        classed = int(values.size)

        if sum(counts) != classed:
            raise PipelineError(
                f"classify: {metric} class counts sum to {sum(counts):,} but "
                f"{classed:,} ZIPs carry a non-null value. Clamping cannot drop a "
                f"ZIP, so the counts and the values were taken over different sets."
            )

        classing[metric] = {
            "scheme": scheme,
            "classes": CLASSES,
            "breaks": edges,
            "class_counts": counts,
            "non_null": classed,
            "break_population": break_n,
            "break_gate": None if scheme == "equal_interval_0_100"
                          else ("all_reporting" if all_reporting else "rankable"),
            "bottom_class_share": round(counts[0] / classed, 4) if classed else None,
            "clamped_low": int((values < edges[0]).sum()),
            "clamped_high": int((values >= edges[-1]).sum()),
        }

    _log_selection_effect(records, classing)
    gated = [m for m in PAINTED if m not in COUNT_METRICS]
    log.info(
        "Classing: %d painted columns, %d classes. Breaks from %s rankable ZIPs for "
        "%d estimated columns; from every reporting ZIP for %d exact counts.",
        len(PAINTED), CLASSES, f"{len(rankable):,}", len(gated),
        len(PAINTED) - len(gated),
    )
    return {"classes": CLASSES, "breaks": {m: c["breaks"] for m, c in classing.items()},
            "classing": classing,
            "break_population": len(rankable)}


def _log_selection_effect(records: dict, classing: dict) -> None:
    inc, exc = [], []
    for r in records.values():
        if r.get("median_sale_price") is not None:
            (inc if noise.rankable(r) else exc).append(r["median_sale_price"])
    if not inc or not exc:
        return
    edges = classing["median_sale_price"]["breaks"]
    bottom_inc = sum(1 for v in inc if class_of(v, edges) == 0) / len(inc)
    bottom_exc = sum(1 for v in exc if class_of(v, edges) == 0) / len(exc)
    classing["median_sale_price"]["selection_effect"] = {
        "median_price_rankable": float(np.median(inc)),
        "median_price_excluded": float(np.median(exc)),
        "bottom_class_share_rankable": round(bottom_inc, 4),
        "bottom_class_share_excluded": round(bottom_exc, 4),
    }


def assign(records: dict, breaks: dict) -> None:
    recs = list(records.values())
    for metric, edges in breaks.items():
        key = f"class_{metric}"
        present = [r for r in recs if r.get(metric) is not None]
        classes = np.searchsorted(edges, [r[metric] for r in present], side="right")
        for r in recs:
            r[key] = None
        for r, k in zip(present, classes.tolist()):
            r[key] = k
