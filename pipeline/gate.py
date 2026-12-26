"""Compare against calibrated month-over-month panel thresholds."""

import json
import logging
import math
from pathlib import Path
from statistics import median

from .contracts import PipelineError, require
from .serialize import COVERAGE, COVERAGE_STATE
from .units import has_sales

log = logging.getLogger(__name__)

GATED = ["median_sale_price", "median_list_price", "median_ppsf", "zhvi"]

# National aggregates catch distribution shifts a per-ZIP threshold can hide.
NATIONAL_MEDIAN_LIMIT = 0.10
HOMES_SOLD_TOTAL_LIMIT = 0.30
COVERAGE_LIMIT = 0.02
# Both must trip. 2026-08 moved zhvi_only (646 ZIPs) by -1.82%, 12 ZIPs from blocking a release.
COVERAGE_MIN_ZIPS = 100

MOVE = 0.25  # "moved" means |new/live - 1| > 25%


# A state with this many ZIPs in Zillow has a housing market. PR and VI have none.
MIN_STATE_ZIPS = 10


def states_without_sales(records: dict) -> list[str]:
    """States Zillow covers and Redfin does not, such as Louisiana since the November 2026 release."""
    valued: dict[str, int] = {}
    selling = set()
    for row in records.values():
        if row.get("zhvi") is not None:
            valued[row.get("state")] = valued.get(row.get("state"), 0) + 1
        if has_sales(row):
            selling.add(row.get("state"))
    return sorted(s for s, n in valued.items() if s and n >= MIN_STATE_ZIPS and s not in selling)


def coverage(records: dict, skip: set[str]) -> dict:
    """Counts for the month-over-month check. `skip` keeps a state Redfin dropped, or brought
    back, from blocking every other state."""
    counts = dict.fromkeys(COVERAGE, 0)
    for row in records.values():
        if row.get("state") not in skip:
            counts[COVERAGE_STATE[has_sales(row), row.get("zhvi") is not None]] += 1
    return counts


def _median(values: list[float]) -> float | None:
    valid = [x for x in values if x is not None and math.isfinite(x)]
    return median(valid) if valid else None


def moved_fraction(new: dict, live: dict, metric: str) -> tuple[float, int]:
    moved = comparable = 0
    for zip_code, row in new.items():
        old = live.get(zip_code)
        if old is None:
            continue
        a, b = row.get(metric), old.get(metric)
        if any(v is None or not math.isfinite(v) or v <= 0 for v in (a, b)):
            continue
        comparable += 1
        if abs(a / b - 1.0) > MOVE:
            moved += 1
    return (moved / comparable if comparable else 0.0), comparable


def load_thresholds(path: Path) -> dict:
    if not path.exists():
        raise PipelineError(
            f"diff-gate baseline missing: {path}. Run "
            f"scripts/calibrate_diff_gate.py against build/panel.parquet."
        )
    return json.loads(path.read_text(encoding="utf-8"))["thresholds"]


def _require_reason(reason):
    require(bool(reason.strip()),
            "override_diff_gate requires a non-empty override_reason. The reason "
            "is recorded verbatim in the manifest; an unexplained override is "
            "indistinguishable from a broken gate.")


def gate(new: dict, live: dict, thresholds: dict, coverage: dict | None = None,
         live_coverage: dict | None = None, override: bool = False,
         reason: str = "", *, live_expected: bool = False) -> dict:
    """Fail closed if a live artifact exists but cannot supply a baseline."""
    failures: list[str] = []
    observed: dict[str, dict] = {}

    if not live:
        if live_expected:
            msg = "live snapshot is on disk but could not be decoded into a baseline"
            if not override:
                raise PipelineError(
                    f"Diff gate FAILED: {msg}. Refusing to publish without a "
                    "month-over-month check. Fix or remove public/data/zip-data.json, "
                    "or pass --override-diff-gate with a written reason after "
                    "confirming the new build is intentional."
                )
            _require_reason(reason)
            log.warning("Gate OVERRIDDEN (%s): %s", reason, msg)
            return {
                "failures": [msg],
                "overridden": True,
                "reason": reason,
                "skipped": "unreadable live snapshot",
            }
        log.warning("No live snapshot to compare against — gate cannot run")
        return {"failures": [], "overridden": False, "reason": "", "skipped": "no live snapshot"}

    for metric in GATED:
        limit = thresholds.get(metric, {}).get("moved_gt_25pct")
        frac, n = moved_fraction(new, live, metric)
        observed[metric] = {"moved_gt_25pct": round(frac, 5), "comparable": n}
        if not n:
            failures.append(f"{metric}: no usable overlapping price comparisons")
        if limit is not None and frac > limit:
            failures.append(
                f"{metric}: {frac:.1%} of {n:,} comparable ZIPs moved >25% (limit {limit:.1%})"
            )

        a = _median([r.get(metric) for r in new.values()])
        b = _median([r.get(metric) for r in live.values()])
        if a is not None and b:
            shift = a / b - 1.0
            observed[metric]["national_median_shift"] = round(shift, 5)
            if abs(shift) > NATIONAL_MEDIAN_LIMIT:
                failures.append(
                    f"{metric}: national median moved {shift:+.1%} "
                    f"(limit +/-{NATIONAL_MEDIAN_LIMIT:.0%})"
                )

    a = sum(r["homes_sold"] for r in new.values() if r.get("homes_sold"))
    b = sum(r["homes_sold"] for r in live.values() if r.get("homes_sold"))
    if b:
        shift = a / b - 1.0
        observed["homes_sold"] = {"national_total_shift": round(shift, 5)}
        if abs(shift) > HOMES_SOLD_TOTAL_LIMIT:
            failures.append(
                f"homes_sold: national total moved {shift:+.1%} "
                f"(limit +/-{HOMES_SOLD_TOTAL_LIMIT:.0%})"
            )

    if coverage and live_coverage:
        for k in COVERAGE:
            prev = live_coverage.get(k)
            if not prev:
                continue
            shift = coverage[k] / prev - 1.0
            observed.setdefault("coverage", {})[k] = round(shift, 5)
            if abs(shift) > COVERAGE_LIMIT and abs(coverage[k] - prev) >= COVERAGE_MIN_ZIPS:
                failures.append(
                    f"coverage.{k} moved {shift:+.1%}, {coverage[k] - prev:+,} ZIPs "
                    f"(limit +/-{COVERAGE_LIMIT:.0%} and {COVERAGE_MIN_ZIPS} ZIPs)"
                )

    report = {
        "failures": failures,
        "observed": observed,
        "overridden": bool(failures and override),
        "reason": reason,
    }
    if failures and not override:
        raise PipelineError("Diff gate FAILED:\n  " + "\n  ".join(failures))
    if failures:
        _require_reason(reason)
        log.warning("Gate OVERRIDDEN (%s): %s", reason, failures)
    return report
