"""Stage driver. Stages write verified artifacts and receipts to build/; publishing is separate."""

import argparse
import json
import logging
import os
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from .contracts import PipelineError
from . import (
    changes, classify, dim, forecast, gate, geom, history, noise, panel, paint, probe, redfin,
    serialize, sources, spatial, units, zhvi,
)

ROOT = probe.ROOT
BUILD = probe.BUILD
LIVE_SNAPSHOT = ROOT / "public" / "data" / "zip-data.json"
LIVE_MANIFEST = probe.LIVE_MANIFEST
ZCTA_META = ROOT / "public" / "data" / "zcta-meta.csv"
ZCTA_GEOM = ROOT / "public" / "data" / "zcta-geom.csv"
GATE_BASELINE = ROOT / "tests" / "baselines" / "diff_gate.json"

log = logging.getLogger("pipeline")


def _report(stage: str, status: str, **fields) -> dict:
    probe.write_report(BUILD, stage, status, **fields)
    return fields


def _stage(stage, function, *args, **kwargs):
    return _report(stage, "ok", **function(*args, **kwargs))


def _require(stage: str) -> dict:
    path = BUILD / f"{stage}_report.json"
    if not path.exists():
        raise PipelineError(f"stage {stage!r} has not run — {path} missing")
    r = json.loads(path.read_text(encoding="utf-8"))
    if r.get("status") != "ok":
        raise PipelineError(f"stage {stage!r} did not succeed: {r.get('status')!r}")
    return r


def run(redfin_csv: Path | None, zhvi_csv: Path | None, skip_probe: bool,
        override_gate: bool = False, override_reason: str = "",
        force: bool = False) -> int:
    if skip_probe and (redfin_csv is None or zhvi_csv is None):
        raise PipelineError("--skip-probe requires both --redfin-csv and --zhvi-csv local inputs")
    BUILD.mkdir(parents=True, exist_ok=True)
    # Receipts must describe only this run.
    for old in BUILD.glob("*_report.json"):
        old.unlink()

    # HEAD + 1 MB shape probe (~0.2 s). Unchanged fingerprint exits 0 without downloading.
    probes: dict[str, dict] = {}
    fingerprints: dict[str, str] = {}
    if not skip_probe:
        probes, fingerprints, unchanged = probe.check(
            LIVE_MANIFEST, force=force or redfin_csv is not None or zhvi_csv is not None,
        )
        if unchanged:
            _report("s0_probe", "ok", probes=probes, fingerprints=fingerprints,
                    unchanged=True)
            return 0

        # Validate the probe header before downloading the 1.33 GB feed.
        binding = units.resolve(sources.probe_header(probes["redfin"]), PipelineError)
        if binding.aliased or binding.missing_yoy:
            log.warning(
                "Redfin header drift seen at probe: aliased=%s missing_yoy=%s",
                binding.aliased, binding.missing_yoy,
            )
    # Local inputs must not inherit fingerprints that would suppress the next upstream update.
    for source, local in (("redfin", redfin_csv), ("zhvi", zhvi_csv)):
        if local is not None:
            fingerprints.pop(source, None)
    _report("s0_probe", "ok", probes=probes, fingerprints=fingerprints)

    tmpdir = None
    try:
        # Downloads to a temp dir outside the working tree, removed in `finally`.
        if redfin_csv is None:
            tmpdir = Path(tempfile.mkdtemp(dir=os.environ.get("RUNNER_TEMP") or None))
            redfin_csv = tmpdir / "all_zips.csv"
            p = probes.get("redfin", {})
            etag = p.get("etag", "")
            sources.download(
                sources.REDFIN_URL, redfin_csv, "Redfin",
                expect_bytes=p.get("content_length") or None,
                # A single-part ETag is the body MD5; a multipart one is not.
                verify_md5=None if sources.is_multipart_etag(etag) else (etag or None),
                expected_probe=p,
            )
        else:
            redfin_csv = Path(redfin_csv)
            if not redfin_csv.exists():
                raise PipelineError(f"--redfin-csv not found: {redfin_csv}")

        zhvi_bytes = (
            Path(zhvi_csv).read_bytes() if zhvi_csv
            else sources.fetch_bytes(sources.ZHVI_URL, "Zillow", expected_probe=probes["zhvi"])
        )
        _report("s1_acquire", "ok",
                redfin_bytes=redfin_csv.stat().st_size, zhvi_bytes=len(zhvi_bytes))

        _require("s1_acquire")
        panel_path = BUILD / "panel.parquet"
        zhvi_panel_path = BUILD / "zhvi-panel.parquet"
        redfin_report, latest_rows = redfin.ingest(redfin_csv, panel_path)
        panel_report = panel.verify(panel_path, redfin_report["rows"])
        zhvi_frame, zhvi_months = zhvi.read(zhvi_bytes)
        del zhvi_bytes
        zhvi_panel_report = zhvi.write_panel(zhvi_frame, zhvi_months, zhvi_panel_path)
        _report("s2_ingest", "ok", redfin=redfin_report, panel=panel_report,
                zhvi_panel=zhvi_panel_report)
    finally:
        if tmpdir is not None:
            shutil.rmtree(tmpdir, ignore_errors=True)

    _require("s2_ingest")
    redfin_records = redfin.latest_records(latest_rows)
    zhvi_records, zhvi_period = zhvi.process(zhvi_frame, zhvi_months)
    zcta = dim.load(ZCTA_META)
    geometry = geom.load(ZCTA_GEOM)

    records, redfin_period, coverage = serialize.assemble(
        zcta, zhvi_records, redfin_records, geometry
    )
    # YoY recomputed from levels, before validation so the range contract sees shipped values.
    changes_report = changes.recompute(panel_path, records, redfin_period)
    validation = serialize.validate(records, redfin_period, zhvi_period)

    now = datetime.now(timezone.utc).isoformat()
    period_begin = next(
        (r.get("period_begin") for r in redfin_records.values() if r.get("period_begin")), None
    )

    no_sales_states = gate.states_without_sales(records)
    if no_sales_states:
        log.warning("Redfin has no sales data for %s. Publishing without it.", ", ".join(no_sales_states))
    assembled = _report("s3_assemble", "ok", validation=validation, changes=changes_report,
                        coverage={**{k: coverage[k] for k in serialize.COVERAGE},
                                  "no_sales_states": no_sales_states})

    live_payload = serialize.read_live(LIVE_SNAPSHOT)
    # Only what the gate and LISA hysteresis read, not all fifty columns.
    prev_ts, live = serialize.decode_live(
        live_payload, keys={*gate.GATED, *units.METRICS, "state", "lisa"},
    )

    # Gate before generating publishable artifacts; earlier stages write working files only.
    _require("s3_assemble")
    live_manifest = probe.read_manifest(LIVE_MANIFEST)
    skip_states = {*no_sales_states, *gate.states_without_sales(live)}
    # File on disk but empty decode = corrupt/stale format; fail closed (see gate.live_expected).
    gate_report = _stage(
        "s4_gate", gate.gate, records, live, gate.load_thresholds(GATE_BASELINE),
        coverage=gate.coverage(records, skip_states),
        live_coverage=gate.coverage(live, skip_states),
        override=override_gate, reason=override_reason,
        live_expected=LIVE_SNAPSHOT.exists(),
    )

    _require("s4_gate")
    noise_report = _stage("s5_noise", noise.measure, panel_path, records)

    forecast_report = _stage("s5b_forecast", forecast.run, zhvi_panel_path, records)

    _require("s5_noise")
    live_lisa = {z: r["lisa"] for z, r in live.items() if r.get("lisa") is not None}
    # Previous holds must expire; absent hold metadata disables carry-forward.
    previous_lisa, previously_held = spatial.hysteresis_inputs(
        live_lisa, live_manifest.get("spatial", {}).get("held"),
        live_manifest.get("redfin", {}).get("period_end"), redfin_period,
    )
    spatial_report = _stage("s5c_spatial", spatial.run, records, previous_lisa, previously_held)

    _require("s5_noise")
    class_report = classify.compute(records)
    classify.assign(records, class_report["breaks"])
    _report("s6_classify", "ok", **class_report)

    # The cross-artifact assertion keeps the map and the detail panel in agreement.
    _require("s6_classify")
    paint_dir = BUILD / "paint"
    if paint_dir.exists():
        shutil.rmtree(paint_dir)
    paint_assets = paint.write(records, classify.PAINTED, paint_dir)
    paint.assert_files_match_classes(records, paint_assets, paint_dir)
    _report("s7_paint", "ok", assets=paint_assets)

    _require("s5b_forecast")
    history_report = _stage(
        "s8_history", history.write, panel_path, zhvi_panel_path, records, BUILD / "history",
        forecast_report["backtest"]["q"],
    )

    # After S5c: earlier, the statistics columns are empty and every ZIP reads as changed.
    encoded = serialize.encode_columns(records)
    change_report = serialize.diff(live_payload, records, encoded)

    out = BUILD / "zip-data.json"
    written = serialize.write_snapshot(records, out, {
        "built_utc": now,
        "period_start": period_begin,
        "period_end": redfin_period,
        "frequency": redfin_report["frequency"],
        "vintage": redfin_report["last_updated"],
        "zhvi_month": zhvi_period,
        "classes": class_report["classes"],
        "breaks": {serialize.PAINTED_SHORT[m]: b for m, b in class_report["breaks"].items()},
        "classing": {serialize.PAINTED_SHORT[m]: c["scheme"]
                     for m, c in class_report["classing"].items()},
    }, encoded)

    live_digest = live_manifest.get("content_digest")

    manifest = {
        "generated_utc": now,
        "previous_content_digest": live_digest,
        "redfin": {
            "period_end": redfin_period,
            "period_begin": period_begin,
            "vintage": redfin_report["last_updated"],
            "rows": redfin_report["rows"],
            "price_quality": {
                **{k: v for k, v in redfin_report["price_quality"].items() if k != "affected"},
                "latest_affected": [e for e in redfin_report["price_quality"]["affected"]
                                    if e["period"] == redfin_period],
            },
            "odd_values": redfin_report["odd_values"],
        },
        "zhvi": {"period_end": zhvi_period, "zips": len(zhvi_records),
                 "panel": zhvi_panel_report},
        "fingerprints": fingerprints,
        "upstream": {k: {"last_modified": v.get("last_modified"),
                         "content_length": v.get("content_length")}
                     for k, v in probes.items()},
        "panel": {k: panel_report[k] for k in ("periods", "zips", "rows")},
        "coverage": assembled["coverage"],
        "orphans": coverage["orphans"],
        "changed": {**change_report, "compared_against_built_utc": prev_ts},
        "validation": validation,
        "changes": changes_report,
        "gate": gate_report,
        "snapshot": written,
        "noise": noise_report,
        "forecast": forecast_report,
        "spatial": spatial_report,
        **{k: class_report[k] for k in ("classes", "classing")},
        "history": history_report,
        "assets": {"paint": paint_assets, "snapshot": "zip-data.json",
                   "history": "history/<zip4>.json"},
    }
    from .release import finalize
    digest = finalize(BUILD, manifest)
    content_changed = live_digest is None or digest != live_digest
    manifest.update(content_digest=digest, content_changed=content_changed)
    metadata = {
        "manifest.json": manifest,
        "orphans.json": {"count": coverage["orphans"], "zips": coverage["orphan_zips"]},
        # The workflow gates publication on content_changed; the frontend reads the dates.
        "last_updated.json": {
            "last_updated_utc": now,
            "period_end": redfin_period,
            "zhvi_period_end": zhvi_period,
            "total_zip_codes": len(records),
            "content_changed": content_changed,
            "content_digest": digest,
            "change_status": change_report["status"],
            "zip_codes_changed": change_report["zips"]["changed"],
            "data_points_changed": change_report["data_points"],
        },
    }
    for name, payload in metadata.items():
        (BUILD / name).write_text(json.dumps(payload, indent=2), encoding="utf-8")
    log.info(
        "Build complete: %s ZIPs, %s; content %s (%s); %s",
        f"{len(records):,}", _change_summary(change_report),
        "CHANGED" if content_changed else "unchanged", digest[:12], BUILD,
    )
    return 0


def _change_summary(report: dict) -> str:
    if report["status"] != serialize.DIFF_COMPARED:
        return f"{report['status']} ({report.get('note', '')})"
    z, top = report["zips"], list(report["by_column"])[:3]
    return (
        f"{z['changed']:,} ZIPs moved (+{z['added']:,} new, -{z['removed']:,} gone), "
        f"{report['data_points']:,} cells"
        + (f"; busiest columns {', '.join(top)}" if top else "")
    )


def main() -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    ap = argparse.ArgumentParser(prog="python -m pipeline")
    ap.add_argument("--redfin-csv", help="local all_zips.csv; skips the 1.33 GB download")
    ap.add_argument("--zhvi-csv", help="local ZHVI csv; skips the download")
    ap.add_argument("--skip-probe", action="store_true", help="offline run; requires both local CSV inputs")
    ap.add_argument("--override-diff-gate", action="store_true",
                    help="publish despite gate failures; requires --override-reason")
    ap.add_argument("--override-reason", default="",
                    help="recorded verbatim in the manifest. An unexplained override is "
                         "indistinguishable from a broken gate.")
    ap.add_argument("--force", action="store_true",
                    help="rebuild even when the upstream fingerprint is unchanged")
    a = ap.parse_args()
    try:
        return run(
            Path(a.redfin_csv) if a.redfin_csv else None,
            Path(a.zhvi_csv) if a.zhvi_csv else None,
            a.skip_probe,
            a.override_diff_gate,
            a.override_reason,
            a.force,
        )
    except PipelineError as e:
        log.error("Pipeline failed: %s", e)
        _report("failure", "failed", error=str(e))
        return 1


if __name__ == "__main__":
    sys.exit(main())
