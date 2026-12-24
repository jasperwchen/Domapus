"""Recompute YoY from the published levels; use the feed YoY only for reconciliation."""

import logging

import pyarrow.dataset as ds
import pyarrow.parquet as pq

from . import panel
from .contracts import RANGES, PipelineError, assert_monthly_axis
from .units import DECIMALS, DEFAULT_DECIMALS, INTEGER_KEYS, METRICS

log = logging.getLogger(__name__)

LAG = 12

# Percent change: (now / before - 1) * 100.
RATIO = (
    "median_sale_price", "median_list_price", "median_ppsf", "median_list_ppsf",
    "homes_sold", "pending_sales", "new_listings", "inventory", "active_listings",
)
# Percentage-point difference on an already-percent level: now - before.
POINT = ("avg_sale_to_list_ratio", "sold_above_list", "off_market_in_two_weeks")
# Level difference in the metric's own unit: whole days, months to 2 dp.
DIFFERENCE = ("median_dom", "months_of_supply")

assert set(RATIO) | set(POINT) | set(DIFFERENCE) == set(METRICS), \
    "every Redfin level must be assigned exactly one change family"

# A base below the metric's own range contract is too small to divide by.
RATIO_FLOOR = {m: max(RANGES[m][0], 1e-9) for m in RATIO}

RECONCILE_TOL = 0.02

# Rounding allowance grows with relative change; worst restated-base miss rate was 0.262%.
RECONCILE_MAX_SHARE = 0.01

# Prices only: Redfin uplifts the newest count YoY for expected revisions but not the level.
RECONCILE = ("median_sale_price", "median_ppsf", "median_list_price", "median_list_ppsf")

# Header spellings cannot establish the feed scale; DOM and supply both changed by 100x.
SCALE_CANDIDATES = (1.0, 100.0)

# Independent level rounding and feed rounding can differ by a day or 0.1 month.
SCALE_TOL = {"median_dom": 1.5, "months_of_supply": 0.3}

# Only ZIPs whose change is well clear of the tolerance can tell the candidates apart; a ZIP
# that did not move agrees with every scale. 8x keeps the vote to real evidence.
SCALE_DISCRIMINATING = 8.0
# Require a dominant candidate despite occasional upstream restatements.
SCALE_MIN_AGREEMENT = 0.50
SCALE_MIN_MARGIN = 10.0
RECONCILE_DIFFERENCE = DIFFERENCE


def _period_map(panel_path, period: str, columns) -> dict:
    """Period filter skips parquet row groups (0.40 s to 0.09 s)."""
    tbl = ds.dataset(panel_path, format="parquet").to_table(
        columns=["zip", *columns], filter=ds.field("period_end") == period
    )
    d = tbl.to_pydict()
    return {z: {c: d[c][i] for c in columns} for i, z in enumerate(d["zip"])}


def periods(panel_path) -> list[str]:
    keys = pq.read_table(panel_path, columns=["period_end"])
    return panel.axis(keys, "period_end")


def _quantisation(metric: str) -> float:
    if metric in INTEGER_KEYS:
        return 0.5
    return 0.5 * 10 ** -DECIMALS.get(metric, DEFAULT_DECIMALS)


def _yoy(metric: str, now, before):
    if now is None or before is None:
        return None
    if metric in RATIO:
        if before < RATIO_FLOOR[metric]:
            return None
        return round((now / before - 1.0) * 100.0, 2)
    if metric == "median_dom":
        return round(now - before, 0)
    return round(now - before, 2)


def recompute(panel_path, records: dict, latest: str) -> dict:
    all_periods = periods(panel_path)
    assert_monthly_axis(all_periods, "Redfin changes")
    if latest not in all_periods:
        raise PipelineError(f"changes: latest period {latest!r} is not in the panel")
    i = all_periods.index(latest)
    if i < LAG:
        raise PipelineError(
            f"changes: only {i + 1} period(s) at or before {latest}; need {LAG + 1} for lag-12"
        )
    base_period = all_periods[i - LAG]

    metrics = list(METRICS)
    base = _period_map(panel_path, base_period, metrics)

    filled = dict.fromkeys(metrics, 0)
    suppressed = dict.fromkeys(RATIO, 0)
    for zip_code, rec in records.items():
        prior = base.get(zip_code)
        for metric in metrics:
            now = rec.get(metric)
            before = prior.get(metric) if prior else None
            v = _yoy(metric, now, before)
            if (v is None and metric in RATIO and now is not None
                    and before is not None and before < RATIO_FLOOR[metric]):
                suppressed[metric] += 1
            rec[f"{metric}_yoy"] = v
            if v is not None:
                filled[metric] += 1

    dropped = {m: n for m, n in suppressed.items() if n}
    report = {
        "lag": LAG,
        "base_period": base_period,
        "latest_period": latest,
        "filled": filled,
        "suppressed_degenerate_base": dropped,
        "reconciliation": _reconcile(panel_path, all_periods, i),
    }
    log.info(
        "Changes: YoY recomputed at lag %d against %s; %s suppressed for a "
        "degenerate base",
        LAG, base_period, sum(dropped.values()) or "none",
    )
    return report


def _pairs(metric: str, now: dict, before: dict):
    for zip_code, row in now.items():
        published = row.get(f"{metric}_yoy")
        prior = before.get(zip_code)
        if published is None or prior is None:
            continue
        base = prior.get(metric)
        ours = _yoy(metric, row.get(metric), base)
        if ours is None or not base:
            continue
        yield zip_code, published, ours, base


def _derive_scale(metric: str, now: dict, before: dict) -> dict:
    """Vote only on changes large enough to distinguish candidate scales."""
    tol = SCALE_TOL[metric]
    floor = SCALE_DISCRIMINATING * tol
    agree = dict.fromkeys(SCALE_CANDIDATES, 0)
    votes = compared = 0
    for _zip, published, ours, _base in _pairs(metric, now, before):
        compared += 1
        if abs(ours) < floor:
            continue
        votes += 1
        for scale in SCALE_CANDIDATES:
            if abs(published / scale - ours) <= tol:
                agree[scale] += 1

    if not votes:
        return {"scale": None, "votes": 0, "compared": compared, "status": "undetermined",
                "reason": (f"no ZIP moved more than {floor} to discriminate on" if compared
                           else "no usable pairs from the optional feed change column and lag-12 levels")}

    shares = {s: agree[s] / votes for s in SCALE_CANDIDATES}
    best = max(shares, key=shares.get)
    runner_up = max((s for s in SCALE_CANDIDATES if s != best), key=shares.get, default=None)
    second = shares[runner_up] if runner_up is not None else 0.0
    evidence = {"votes": votes, "compared": compared, "status": "established",
                "agreement": {str(s): round(v, 4) for s, v in shares.items()},
                "tolerance": tol, "discriminating_floor": floor}

    dominant = second == 0.0 or shares[best] / second >= SCALE_MIN_MARGIN
    if shares[best] < SCALE_MIN_AGREEMENT or not dominant:
        raise PipelineError(
            f"changes: cannot establish the scale of Redfin's published {metric}_yoy "
            f"column against our lag-12 level difference on {votes:,} ZIPs that moved more "
            f"than {floor}.\n"
            f"Agreement per candidate: "
            + ", ".join(f"x{s:g}={shares[s]:.1%}" for s in SCALE_CANDIDATES)
            + f"\nBest x{best:g} at {shares[best]:.1%} needs at least "
            f"{SCALE_MIN_AGREEMENT:.0%} and a {SCALE_MIN_MARGIN:g}x margin over the "
            f"runner-up ({second:.1%}).\n"
            f"Either the column now means something other than a level difference, or its "
            f"scale is outside SCALE_CANDIDATES, or SCALE_TOL[{metric!r}] = {tol} no longer "
            f"covers the published level's rounding. Nothing published depends on this "
            f"column — {metric}_yoy ships from our own levels — but it is the evidence that "
            f"our arithmetic matches upstream's, so check the feed before widening anything."
        )

    evidence["scale"] = best
    return evidence


def _reconcile(panel_path, all_periods: list[str], latest_index: int) -> dict:
    """Check the second-newest period to avoid revision uplift on counts."""
    if latest_index < LAG + 1:
        reason = "not enough history behind the newest period"
        metrics = {}
        for metric in RECONCILE_DIFFERENCE:
            metrics[metric] = {"status": "undetermined", "compared": 0, "skipped": reason}
            log.warning("Changes: %s feed scale undetermined: %s; 0 comparisons, 0 votes",
                        metric, reason)
        return {"checked": False, "reason": reason, "metrics": metrics,
                "feed_scale": {m: None for m in RECONCILE_DIFFERENCE}}

    period = all_periods[latest_index - 1]
    base_period = all_periods[latest_index - 1 - LAG]
    metrics = list(RECONCILE) + list(RECONCILE_DIFFERENCE)
    cols = metrics + [f"{m}_yoy" for m in metrics]
    now = _period_map(panel_path, period, cols)
    before = _period_map(panel_path, base_period, metrics)

    out, failures, scales = {}, [], {}
    for metric in metrics:
        difference = metric in RECONCILE_DIFFERENCE
        if difference:
            evidence = scales[metric] = _derive_scale(metric, now, before)
            scale = evidence["scale"]
            if scale is None:
                out[metric] = {"status": "undetermined", "compared": evidence["compared"],
                               "skipped": evidence["reason"]}
                log.warning("Changes: %s feed scale undetermined: %s; %d comparisons, %d votes",
                            metric, evidence["reason"], evidence["compared"], evidence["votes"])
                continue
            tol = SCALE_TOL[metric]
        else:
            quant = _quantisation(metric)

        compared = exceeded = 0
        worst, worst_zip = 0.0, None
        for zip_code, published, ours, base in _pairs(metric, now, before):
            compared += 1
            if difference:
                gap = abs(published / scale - ours)
                bound = tol
            else:
                gap = abs(ours - published)
                bound = max(RECONCILE_TOL, (abs(ours) + 100.0) * quant / base)
            if gap > bound:
                exceeded += 1
            if gap > worst:
                worst, worst_zip = gap, zip_code

        share = exceeded / compared if compared else 0.0
        out[metric] = {
            "compared": compared, "exceeded": exceeded, "share": round(share, 5),
            "max_abs_gap": round(worst, 4), "worst_zip": worst_zip,
        }
        if difference:
            out[metric].update(feed_scale=scale, status="checked")
        if share > RECONCILE_MAX_SHARE:
            prefix = f"  {metric}: {exceeded:,} of {compared:,} ZIPs ({share:.2%})"
            if difference:
                message = f"differ from the published column by more than {tol} (feed scale x{scale:g});"
            else:
                message = "exceed their quantisation bound;"
            failures.append(f"{prefix} {message} worst gap {worst:.4f} at ZIP {worst_zip}")

    # Losing every comparison would let a units change ship unseen.
    live = [m for m, r in out.items() if r.get("compared") and r.get("status") != "undetermined"]
    if not live:
        raise PipelineError(
            f"changes: no metric could be reconciled against Redfin's published columns on "
            f"{period}. Reasons: "
            + "; ".join(f"{m}={r.get('skipped', 'no overlapping ZIPs')}"
                        for m, r in out.items())
            + "\nThis is the only check that our lag-12 arithmetic matches upstream's."
        )

    if failures:
        raise PipelineError(
            f"changes: recomputed YoY disagrees with Redfin's published column on "
            f"{period} for more than {RECONCILE_MAX_SHARE:.0%} of ZIPs. A lag error "
            f"or a units change looks exactly like this.\n" + "\n".join(failures)
        )
    log.info(
        "Changes: reconciled %d metric(s) on %s; feed scale %s",
        len(live), period,
        ", ".join(f"{m}=x{scales[m]['scale']:g}" for m in RECONCILE_DIFFERENCE
                  if scales[m]["scale"] is not None) or "not established",
    )
    return {"checked": True, "period": period, "base_period": base_period,
            "flat_tolerance": RECONCILE_TOL, "max_share": RECONCILE_MAX_SHARE,
            "feed_scale": {m: e["scale"] for m, e in scales.items()},
            "scale_evidence": scales,
            "metrics": out}
