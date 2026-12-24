"""Estimate median sampling noise as K / sqrt(n). Lag 3 avoids shared transactions."""

import logging

import numpy as np
import pyarrow.parquet as pq

from . import panel
from .contracts import PipelineError

log = logging.getLogger(__name__)

# MAD -> sd under normality.
MAD_TO_SD = 1.4826

# Lag 1 recovers only about 43% of K because consecutive rows share transactions (rho1 about 0.70).
LAG_USED = 3
LAG_SWEEP = range(1, 8)

# Implied sample sizes move with K each release.
TIER_EDGES = (0.10, 0.06, 0.04)

RANKABLE_RSE = TIER_EDGES[0]

# K(lag 4)/K(lag 3) above this means the filter is measuring trend, not noise.
PLATEAU_MAX = 1.15


def _pivot(panel_path, column: str, index) -> np.ndarray:
    periods, zips = index
    tbl = pq.read_table(panel_path, columns=["zip", "period_end", column])
    return panel.dense(tbl, "period_end", "zip", column, periods, zips)


def panel_index(panel_path) -> tuple[list[str], list[str]]:
    keys = pq.read_table(panel_path, columns=["zip", "period_end"])
    return panel.axis(keys, "period_end"), panel.axis(keys, "zip")


def _residuals(L, N, lag):
    d = L[lag:-lag] - 0.5 * (L[: -2 * lag] + L[2 * lag :])
    with np.errstate(divide="ignore", invalid="ignore"):
        w = np.sqrt(1.0 / N[lag:-lag] + 0.25 / N[: -2 * lag] + 0.25 / N[2 * lag :])
        return d / w


def _mad_scale(values):
    return float(MAD_TO_SD * np.median(np.abs(values - np.median(values))))


def calibrate_K(L: np.ndarray, N: np.ndarray, lag: int) -> float:
    s = _residuals(L, N, lag).ravel()
    s = s[np.isfinite(s)]
    if s.size == 0:
        raise PipelineError(f"noise: lag {lag} left no finite residuals to fit K on")
    return _mad_scale(s)


def _lag_report(ks, k, plateau, **fields):
    return {
        "K": round(k, 4), **fields,
        "K_lag": [round(value, 4) for value in ks],
        "plateau_ratio": round(plateau, 4),
    }


def calibrate(L: np.ndarray, N: np.ndarray) -> dict:
    ks = [calibrate_K(L, N, lag) for lag in LAG_SWEEP]
    k_used = ks[LAG_USED - 1]
    plateau = ks[LAG_USED] / k_used

    buckets = _k_by_sample_size(L, N)

    if not (0.2 <= k_used <= 1.5):
        raise PipelineError(
            f"noise: K = {k_used:.4f} is outside any plausible range for the log "
            f"scale of ZIP sale prices. The panel's units have probably changed."
        )
    if plateau > PLATEAU_MAX:
        log.warning(
            "noise: K(lag 4)/K(lag 3) = %.3f exceeds %.2f — the plateau that "
            "justifies lag 3 is weakening; check for a trend the filter is not "
            "removing", plateau, PLATEAU_MAX,
        )

    return {**_lag_report(ks, k_used, plateau, K_lag_used=LAG_USED), "K_by_sample_size": buckets}


def _k_by_sample_size(L: np.ndarray, N: np.ndarray) -> dict:
    """Thin samples have higher K, so a pooled K understates their error."""
    lag = LAG_USED
    s = _residuals(L, N, lag)
    n = N[lag:-lag]

    out = {}
    for lo, hi in ((1, 3), (3, 5), (5, 10), (10, 20), (20, 40), (40, 80), (80, 160), (160, None)):
        m = (n >= lo) & np.isfinite(s) if hi is None else (n >= lo) & (n < hi) & np.isfinite(s)
        v = s[m]
        label = f"{lo}+" if hi is None else f"{lo}-{hi - 1}"
        out[label] = round(_mad_scale(v), 4) if v.size else None
    return out


def rankable(rec: dict) -> bool:
    return (rec.get("rel") or 0) >= 1


def tier_of(rse: float | None) -> int:
    if rse is None:
        return 0
    for tier, edge in enumerate(TIER_EDGES):  # 0.10, 0.06, 0.04
        if rse >= edge:
            return tier
    return 3


# K for other positive metrics, same estimator. Only `median_dom` reaches the wire
# (`dom_rse`); the sale-to-list K is a diagnostic. Neither changes the paint byte.
PER_METRIC = ("median_dom", "avg_sale_to_list_ratio")
RSE_COLUMN = {"median_dom": "dom_rse"}


def measure_per_metric(panel_path, records: dict, index, N: np.ndarray) -> dict:
    out = {}
    for metric in PER_METRIC:
        values = _pivot(panel_path, metric, index)
        with np.errstate(divide="ignore", invalid="ignore"):
            L = np.log(np.where(values > 0, values, np.nan))
        ks = [calibrate_K(L, N, lag) for lag in LAG_SWEEP]
        k = ks[LAG_USED - 1]
        out[metric] = _lag_report(ks, k, ks[LAG_USED] / k)

        column = RSE_COLUMN.get(metric)
        if column is None:
            continue
        filled = 0
        for rec in records.values():
            n = rec.get("homes_sold")
            if n and rec.get(metric) is not None:
                rec[column] = round(k / (n ** 0.5), 6)
                filled += 1
            else:
                rec[column] = None
        out[metric]["column"] = column
        out[metric]["filled"] = filled

    log.info(
        "Noise (per-metric): %s",
        ", ".join(f"K[{m}] = {v['K']:.4f}" for m, v in out.items()),
    )
    return out


def measure(panel_path, records: dict) -> dict:
    index = panel_index(panel_path)
    prices = _pivot(panel_path, "median_sale_price", index)
    counts = _pivot(panel_path, "homes_sold", index)

    with np.errstate(divide="ignore", invalid="ignore"):
        L = np.log(np.where(prices > 0, prices, np.nan))
    N = np.where(counts > 0, counts, np.nan)

    fit = calibrate(L, N)
    K = fit["K"]
    fit["per_metric"] = measure_per_metric(panel_path, records, index, N)

    tiers = dict.fromkeys(range(4), 0)
    rankable = 0
    reporting = 0
    for rec in records.values():
        n = rec.get("homes_sold")
        rse = K / (n ** 0.5) if n else None
        rec["msp_rse"] = None if rse is None else round(rse, 6)
        rec["rel"] = tier_of(rse)
        tiers[rec["rel"]] += 1
        if n:
            reporting += 1
            if rec["rel"] >= 1:
                rankable += 1

    implied_n = int(-(-((K / RANKABLE_RSE) ** 2) // 1))  # ceil
    fit.update(
        tiers=tiers, reporting_zips=reporting, rankable_zips=rankable,
        rankable_share=round(rankable / reporting, 4) if reporting else 0.0,
        rankable_rse=RANKABLE_RSE, rankable_n_implied=implied_n,
        tier_n_implied=[int(-(-((K / e) ** 2) // 1)) for e in TIER_EDGES],
    )

    log.info(
        "Noise: K = %.4f (lag %d, plateau %.3f); %s of %s reporting ZIPs are "
        "rankable at rse < %.0f%% (n >= %d), %.1f%%",
        K, LAG_USED, fit["plateau_ratio"], f"{rankable:,}", f"{reporting:,}",
        RANKABLE_RSE * 100, implied_n, fit["rankable_share"] * 100,
    )
    return fit
