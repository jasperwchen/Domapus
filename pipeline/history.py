"""ZIP4 history buckets fetched on click (about 6 KB gzipped versus ZIP3's 43 KB)."""

import itertools
import json
import logging
from pathlib import Path
from statistics import median_high

from .contracts import PipelineError, require

log = logging.getLogger(__name__)

# series -> (panel column, wire scale). Integers on the wire.
REDFIN_SERIES = {
    "msp": ("median_sale_price", 1),
    "hs": ("homes_sold", 1),
}
ZHVI_SCALE = 1
SIGMA_SCALE = 10000
FORECAST_HORIZONS = (1, 3, 6, 12)
BUCKET_DEPTH = 4

# `at` = first period of a real discontinuity, else None. A note may name a series with no array.
SERIES_NOTES = {
    "abv": {
        "at": None,
        "note": "Measured against the original list price from the May 2026 Redfin "
                "restatement onward; homes that sold above a reduced price no longer count. "
                "Redfin restated the full history, so this series is internally consistent, "
                "but it runs about 6.7 points above what this site published before "
                "2026-06.",
    },
    "mlp": {
        "at": None,
        "note": "Narrowed to new listings only in the May 2026 Redfin restatement. Redfin "
                "restated the full history, so this series is internally consistent, but it "
                "runs about $8,200 below what this site published before 2026-06.",
    },
}


def _encode(value, scale):
    if value is None:
        return None
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    if v != v:  # NaN
        return None
    return int(round(v * scale))


def _row_to_wire(row, scale):
    import numpy as np

    finite = np.isfinite(row)
    if not finite.any():
        return None
    scaled = np.where(finite, np.round(row * scale), 0).astype(np.int64)
    return [int(v) if ok else None for v, ok in zip(scaled.tolist(), finite.tolist())]


def write(panel_path: Path, zhvi_panel_path: Path, records: dict, out_dir: Path,
          q_table: dict) -> dict:
    import pyarrow.parquet as pq

    from . import panel

    redfin_cols = ["zip", "period_end"] + [c for c, _ in REDFIN_SERIES.values()]
    tbl = pq.read_table(panel_path, columns=redfin_cols)
    periods, panel_zips = panel.axis(tbl, "period_end"), panel.axis(tbl, "zip")
    panel_at = {z: i for i, z in enumerate(panel_zips)}
    series_data = {
        short: (panel.dense(tbl, "zip", "period_end", col, panel_zips, periods), panel_at, scale)
        for short, (col, scale) in REDFIN_SERIES.items()
    }
    del tbl
    months, zhvi_zips, zhvi = panel.zhvi_matrix(zhvi_panel_path)
    series_data["zhvi"] = (zhvi.T, {z: i for i, z in enumerate(zhvi_zips)}, ZHVI_SCALE)

    # Forecast path + residual sigma; the client builds any band as q[h][p] * sig.
    forecasts = {}
    for zip_code, rec in records.items():
        f = [rec.get(f"f_h{h}") for h in FORECAST_HORIZONS]
        sig = _encode(rec.get("f_sigma"), SIGMA_SCALE)
        if sig is not None and any(v is not None for v in f):
            forecasts[zip_code] = (f, sig)

    if out_dir.exists():
        for stale in out_dir.glob("*.json"):
            stale.unlink()
    out_dir.mkdir(parents=True, exist_ok=True)

    def series(z):
        rec = {}
        for short, (matrix, index, scale) in series_data.items():
            row = index.get(z)
            if row is not None:
                wire = _row_to_wire(matrix[row], scale)
                if wire is not None:
                    rec[short] = wire
        if rec and z in forecasts:
            rec["f"], rec["sig"] = forecasts[z]
        return rec

    # Sorted ZIPs arrive grouped by prefix, so only one bucket is ever held in memory.
    buckets: list[str] = []
    bucket_sizes = []
    zips_written = forecast_zips = 0
    for bucket, group in itertools.groupby(sorted(set(panel_zips) | set(zhvi_zips)),
                                           key=lambda z: z[:BUCKET_DEPTH]):
        zips = {z: rec for z in group if (rec := series(z))}
        if not zips:
            continue
        path = out_dir / f"{bucket}.json"
        path.write_text(json.dumps({"bucket": bucket, "zips": zips}, separators=(",", ":")),
                        encoding="utf-8")
        buckets.append(bucket)
        bucket_sizes.append(path.stat().st_size)
        zips_written += len(zips)
        forecast_zips += sum("f" in rec for rec in zips.values())

    # Shared axes, q table and notes go once in index.json (~52 MB saved vs inlining).
    index = {
        "bucket_depth": BUCKET_DEPTH,
        "periods": periods,
        "zhvi_months": months,
        "scales": {short: scale for short, (_, _, scale) in series_data.items()} | {"sig": SIGMA_SCALE},
        "horizons": list(FORECAST_HORIZONS),
        "q": q_table,
        "notes": SERIES_NOTES,
        "buckets": buckets,
    }
    index_path = out_dir / "index.json"
    index_path.write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
    index_bytes = index_path.stat().st_size
    total_bytes = sum(bucket_sizes) + index_bytes

    written = len(buckets)
    _assert_contracts(out_dir, periods, months, written)

    report = {
        "buckets": written,
        "zips": zips_written,
        "periods": len(periods),
        "zhvi_months": len(months),
        "series": sorted(series_data),
        "forecast_zips": forecast_zips,
        "bytes_total": total_bytes,
        "bytes_median": median_high(bucket_sizes),
        "bytes_index": index_bytes,
        "bucket_depth": BUCKET_DEPTH,
        "period_first": periods[0],
        "period_last": periods[-1],
    }
    log.info(
        "History: %s buckets, %s ZIPs, %d periods x %d ZHVI months, %.1f MB total "
        "(median bucket %s B)",
        f"{written:,}", f"{zips_written:,}", len(periods), len(months),
        total_bytes / 1048576, f"{report['bytes_median']:,}",
    )
    return report


def _assert_contracts(out_dir: Path, periods, months, written) -> None:
    require(written != 0, "history: no buckets written")
    require(periods == sorted(set(periods)), "history: periods are not sorted and unique")
    require(months == sorted(set(months)), "history: zhvi_months are not sorted and unique")

    buckets = [p for p in out_dir.glob("*.json") if p.stem != "index"]
    bad = [p.stem for p in buckets if len(p.stem) != BUCKET_DEPTH or not p.stem.isdigit()]
    require(not bad, f"history: bucket name(s) not {BUCKET_DEPTH} digits: {bad[:5]}")

    # Array lengths are the chart contract; a short array silently truncates a series.
    idx = json.loads((out_dir / "index.json").read_text(encoding="utf-8"))
    require(idx["periods"] == periods and idx["zhvi_months"] == months,
            "history: index.json did not round-trip its axes")
    require(len(idx["buckets"]) == written,
            f"history: index lists {len(idx['buckets'])} buckets, {written} were written")
    sample = sorted(buckets)[0]
    back = json.loads(sample.read_text(encoding="utf-8"))
    sizes = {short: len(periods) for short in REDFIN_SERIES} | {
        "zhvi": len(months), "f": len(FORECAST_HORIZONS),
    }
    for z, rec in back["zips"].items():
        for short, expected in sizes.items():
            if short not in rec or len(rec[short]) == expected:
                continue
            prefix = f"history: {sample.name} {z}.{short} has {len(rec[short])}"
            if short == "f":
                raise PipelineError(f"{prefix} horizons, expected {expected}")
            axis = "months" if short == "zhvi" else "periods"
            raise PipelineError(f"{prefix} points for {expected} {axis}")
    for short, meta in SERIES_NOTES.items():
        if meta["at"] is not None and meta["at"] not in periods:
            raise PipelineError(
                f"history: {short} break period {meta['at']!r} is not one of the periods"
            )
