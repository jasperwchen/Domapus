"""Calibrate from real consecutive-period panel transitions, never the buggy archived snapshots.
Usage: python scripts/calibrate_diff_gate.py [panel.parquet] [zhvi.csv]
"""

import json
import math
import sys
from pathlib import Path

import numpy as np
import pyarrow.compute as pc
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "tests" / "baselines" / "diff_gate.json"

sys.path.insert(0, str(ROOT))
from pipeline import panel, zhvi  # noqa: E402  (needs ROOT on the path first)

PANEL_METRICS = ["median_sale_price", "median_list_price", "median_ppsf"]
MOVE = 0.25
P = 0.99
SAFETY = 1.5

# ZHVI had zero >25% moves in 318 transitions; the 1% floor tolerates isolated outliers.
FLOOR = 0.01


def _quantile(values, q):
    v = sorted(values)
    if not v:
        return None
    idx = (len(v) - 1) * q
    lo, hi = math.floor(idx), math.ceil(idx)
    return v[lo] * (1 - (idx - lo)) + v[hi] * (idx - lo)


def _moved_share(series: np.ndarray) -> list[float]:
    """Share moving over MOVE per transition, with finite observations and a nonzero base."""
    out = []
    for i in range(1, len(series)):
        older, newer = series[i - 1], series[i]
        ok = np.isfinite(newer) & np.isfinite(older) & (older != 0.0)
        comparable = int(ok.sum())
        if comparable < 1000:
            continue
        moved = int((np.abs(newer[ok] / older[ok] - 1.0) > MOVE).sum())
        out.append(moved / comparable)
    return out


def from_panel(panel_path: Path) -> tuple[dict, dict]:
    # Dense processing uses ~47 MB per metric instead of ~3 GB of nested dictionaries.
    tbl = pq.read_table(panel_path, columns=["zip", "period_end"] + PANEL_METRICS)
    periods = sorted(pc.unique(tbl["period_end"]).to_pylist())
    zips = sorted(pc.unique(tbl["zip"]).to_pylist())

    dists = {
        m: _moved_share(panel.dense(tbl, "period_end", "zip", m, periods, zips))
        for m in PANEL_METRICS
    }
    return dists, {"transitions": len(periods) - 1, "periods": len(periods)}


def from_zhvi(csv_path: Path) -> list[float]:
    # Parse with the pipeline reader to keep dates and ZIP spellings consistent.
    frame, date_cols = zhvi.read(csv_path.read_bytes())
    return _moved_share(frame[date_cols].to_numpy(dtype="float64").T)


def main() -> int:
    panel = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "build" / "panel.parquet"
    dists, meta = from_panel(panel)
    if len(sys.argv) > 2:
        dists["zhvi"] = from_zhvi(Path(sys.argv[2]))

    thresholds = {}
    for metric, dist in dists.items():
        if not dist:
            continue
        p99 = _quantile(dist, P)
        thresholds[metric] = {
            "moved_gt_25pct": round(min(1.0, max(p99 * SAFETY, FLOOR)), 5),
            "observed_p99": round(p99, 5),
            "observed_max": round(max(dist), 5),
            "observed_median": round(_quantile(dist, 0.5), 5),
            "transitions": len(dist),
        }

    payload = {
        "generated_from": {
            "panel": str(panel.name),
            "panel_periods": meta["periods"],
            "panel_transitions": meta["transitions"],
        },
        "rule": f"max(P{int(P * 100)} of the observed moved>{int(MOVE * 100)}% "
                f"distribution x {SAFETY}, floor {FLOOR})",
        "note": "NOT calibrated from public/data/archive/*.json.gz — those were "
                "produced by the buggy pipeline and would bake the defect in.",
        "thresholds": thresholds,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(payload, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
