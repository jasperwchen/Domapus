import subprocess
import sys
from datetime import date, timedelta
from itertools import pairwise

import pytest

from conftest import (
    ROOT, SAMPLE, SAMPLE_2026_08, assemble_records, envelope, feed_header, metadata, months_back,
    read_json, write_json, zillow_records,
)

from pipeline import changes, dim, probe, redfin, serialize, sources, zhvi
from pipeline.contracts import (
    PipelineError,
    RANGES,
    assert_columns_absent,
    assert_ranges,
    assert_zip_format,
)
from pipeline.units import (
    METRICS,
    READ_COLUMNS,
    coerce,
    resolve,
)


def test_primary_key_is_unique(ingested):
    report, _ = ingested
    assert report["rows"] <= report["periods"] * report["zips"]
    assert report["periods"] == 13
    assert report["latest_period"] == report["period_max"]


@pytest.mark.parametrize("damage,message", [
    ("duplicate", "is NOT unique"),
    ("order", "not descending"),
    ("zip", "not 5 digits"),
    ("seasonal", "IS SEASONALLY ADJUSTED"),
])
def test_invalid_redfin_rows_are_rejected(tmp_path, damage, message):
    header, first, *rest = SAMPLE.read_text(encoding="utf-8").splitlines()
    if damage == "duplicate":
        # Insert within the newest period to reach the key check.
        rows = [first, first, *rest]
    elif damage == "order":
        rows = [rest[-1], first, *rest[:-1]]
    elif damage == "zip":
        cols = first.split(",")
        cols[header.split(",").index("REGION NAME")] = "501"
        rows = [",".join(cols), *rest]
    else:
        header += ",IS SEASONALLY ADJUSTED"
        rows = _seasonal_rows([first, *rest], true_row=3)
    path = tmp_path / "bad.csv"
    path.write_text("\n".join([header, *rows]), encoding="utf-8")
    with pytest.raises(PipelineError, match=message):
        redfin.ingest(path, tmp_path / "p.parquet")


def _seasonal_rows(rows, true_row=None):
    return [f"{row},{'true' if i == true_row else 'false'}" for i, row in enumerate(rows)]


def test_seasonally_adjusted_column_holding_false_is_accepted(tmp_path, ingested_panel):
    import pyarrow.parquet as pq

    header, *rows = SAMPLE.read_text(encoding="utf-8").splitlines()
    csv = tmp_path / "sa.csv"
    csv.write_text("\n".join([header + ",IS SEASONALLY ADJUSTED", *_seasonal_rows(rows)]), encoding="utf-8")
    report, _ = redfin.ingest(csv, tmp_path / "p.parquet")
    path, (plain, _) = ingested_panel
    assert report["rows"] == plain["rows"]
    assert pq.read_table(tmp_path / "p.parquet").equals(pq.read_table(path))


def test_property_type_column_reappearing_is_rejected():
    with pytest.raises(PipelineError, match="REAPPEARED"):
        assert_columns_absent(["PERIOD END", "PROPERTY TYPE"], "test")


def _lag12_from(path):
    import csv
    rows = list(csv.DictReader(path.open(encoding="utf-8")))
    binding = resolve(rows[0].keys(), PipelineError)
    ps = sorted({r["PERIOD END"] for r in rows}, reverse=True)
    newest, lag = ps[0], ps[changes.LAG]
    now_rows, before_rows = (
        {r["REGION NAME"]: r for r in rows if r["PERIOD END"] == period}
        for period in (newest, lag)
    )

    def num(row, header):
        v = (row.get(header) or "").strip()
        try:
            return float(v)
        except ValueError:
            return None

    now, before = {}, {}
    for zip_code, a in now_rows.items():
        if zip_code not in before_rows:
            continue
        b = before_rows[zip_code]
        now[zip_code] = {
            **{m: num(a, binding.level[m]) for m in changes.DIFFERENCE},
            **{f"{m}_yoy": num(a, binding.yoy[m]) for m in changes.DIFFERENCE
               if binding.yoy[m]},
        }
        before[zip_code] = {m: num(b, binding.level[m]) for m in changes.DIFFERENCE}
    return now, before


@pytest.mark.parametrize(
    "fixture, dom_scale",
    [(SAMPLE, 100.0), (SAMPLE_2026_08, 1.0)],
    ids=["2026-07 feed", "2026-08 feed"],
)
def test_difference_family_scale_is_derived_from_the_data(fixture, dom_scale):
    now, before = _lag12_from(fixture)
    assert changes._derive_scale("median_dom", now, before)["scale"] == dom_scale
    # Months of supply is still "(%)" and still x100 in both generations.
    assert changes._derive_scale("months_of_supply", now, before)["scale"] == 100.0


def test_a_scale_outside_the_candidates_is_refused_not_rounded_to_the_nearest():
    now, before = _lag12_from(SAMPLE)
    bad = {z: {**r, "median_dom_yoy": (r["median_dom_yoy"] or 0) / 14.0}
           for z, r in now.items()}
    with pytest.raises(PipelineError, match="cannot establish the scale"):
        changes._derive_scale("median_dom", bad, before)


@pytest.mark.parametrize("key,value,expected", [
    ("median_dom_yoy", -654.0, -654.0),
    ("months_of_supply_yoy", -8175.0, -8175.0),
    ("median_dom", 43.4, 43),
    ("months_of_supply", 3.4567, 3.46),
    ("homes_sold", 0, 0),
    ("homes_sold", None, None),
    ("homes_sold", "NA", None),
    ("median_dom", 0, 0),
])
def test_coerce_wire_precision_and_nulls(key, value, expected):
    assert coerce(key, value) == expected


def test_the_feeds_own_yoy_never_reaches_the_wire(ingested_panel):
    panel, (_, rows) = ingested_panel
    records = redfin.latest_records(rows)
    for rec in records.values():
        rec["median_dom_yoy"] = 999_999.0
        rec["months_of_supply_yoy"] = 999_999.0

    period = next(iter(records.values()))["period_end"]
    changes.recompute(panel, records, period)

    assert not [z for z, r in records.items() if r["median_dom_yoy"] == 999_999.0], \
        "recompute left the feed's value in place"
    lo, hi = RANGES["median_dom_yoy"]
    for zip_code, rec in records.items():
        v = rec["median_dom_yoy"]
        assert v is None or lo <= v <= hi, (zip_code, v)


def test_percent_columns_are_not_multiplied_again(latest):
    for zip_code, rec in latest.items():
        v = coerce("avg_sale_to_list_ratio", rec["avg_sale_to_list_ratio"])
        if v is not None:
            assert 50 <= v <= 200, (zip_code, v)


def test_mom_columns_are_never_read():
    assert not [c for c in READ_COLUMNS if "MOM" in c]
    assert len(READ_COLUMNS) == 36


def test_both_header_generations_bind_to_the_same_keys():
    old = resolve(feed_header(SAMPLE), PipelineError)
    header = feed_header(SAMPLE_2026_08)
    new = resolve(header, PipelineError)

    assert old.yoy["median_dom"] == "MEDIAN DAYS ON MARKET YOY (%)"
    assert new.yoy["median_dom"] == "MEDIAN DAYS ON MARKET YOY (DAYS)"
    # 2026-11 renamed MONTHS OF SUPPLY YOY to "(MONTHS)", so the 2026-08 file is one behind.
    assert new.aliased == {"months_of_supply_yoy": "MONTHS OF SUPPLY YOY (%)"}
    assert old.aliased == {"median_dom_yoy": "MEDIAN DAYS ON MARKET YOY (%)",
                           "months_of_supply_yoy": "MONTHS OF SUPPLY YOY (%)"}
    current = [c.replace("MONTHS OF SUPPLY YOY (%)", "MONTHS OF SUPPLY YOY (MONTHS)")
               for c in header]
    assert not resolve(current, PipelineError).aliased, \
        "the newest spelling must be listed first in YOY_HEADERS"
    for b in (old, new):
        assert set(b.level) == set(METRICS)
        assert not b.missing_yoy
        assert len(b.read_columns) == 36


@pytest.mark.parametrize("replacement,error", [
    pytest.param([], "LEVEL column", id="missing"),
    pytest.param(
        ["MEDIAN DAYS ON MARKET (D)"], r"Closest in file: \['MEDIAN DAYS ON MARKET \(D\)'", id="near-miss",
    ),
])
def test_missing_level_column_stops_the_run(replacement, error):
    header = feed_header(SAMPLE)
    i = header.index("MEDIAN DAYS ON MARKET (DAYS)")
    header[i:i + 1] = replacement
    with pytest.raises(PipelineError, match=error):
        resolve(header, PipelineError)


def test_a_yoy_column_the_feed_drops_becomes_a_null_panel_column(tmp_path):
    import csv

    import pyarrow.parquet as pq

    rows = list(csv.reader(SAMPLE.open(encoding="utf-8", newline="")))
    drop = rows[0].index("MEDIAN DAYS ON MARKET YOY (%)")
    trimmed = tmp_path / "no_dom_yoy.csv"
    rows = [r[:drop] + r[drop + 1:] for r in rows]
    binding = resolve(rows[0], PipelineError)
    assert binding.missing_yoy == ["median_dom"]
    assert binding.yoy["median_dom"] is None
    assert len(binding.read_columns) == 35

    with trimmed.open("w", encoding="utf-8", newline="") as f:
        csv.writer(f, lineterminator="\n").writerows(rows)

    panel = tmp_path / "panel.parquet"
    report, latest_rows = redfin.ingest(trimmed, panel)
    assert report["binding"]["missing_yoy"] == ["median_dom"]

    tbl = pq.read_table(panel)
    assert tbl.column_names == redfin.PANEL_COLUMNS
    assert tbl["median_dom_yoy"].null_count == tbl.num_rows
    assert tbl["median_dom"].null_count < tbl.num_rows
    assert redfin.latest_records(latest_rows)[latest_rows[0]["REGION NAME"]][
        "median_dom_yoy"] is None


def test_snapshot_wire_schema():
    fields = serialize.SNAPSHOT_COLUMNS
    assert len(fields) == len(set(fields)) == 49
    assert not [k for k in fields if k.endswith("_mom") and k != "zhvi_mom"]
    assert "zhvi_mom" in fields
    assert {"al", "mos", "lppsf"} <= set(fields)
    for key in METRICS:
        assert key in serialize.SOURCE_OF.values(), key
        assert f"{key}_yoy" in serialize.SOURCE_OF.values(), key
    assert set(fields) <= serialize.SCALES.keys()
    assert set(serialize.PAINTED_SHORT.values()) <= set(fields)
    assert len(serialize.PAINTED_SHORT) == 8


def test_snapshot_round_trip_preserves_shape_leading_zeros_and_nulls(tmp_path, tiny_records):
    tiny_records["00501"]["median_dom"] = 0
    tiny_records["07002"]["median_dom"] = None
    out = tmp_path / "zip-data.json"
    serialize.write_snapshot(tiny_records, out, envelope())
    back = read_json(out)
    assert "00501" in back["z"], "leading zero destroyed"
    assert back["f"] == serialize.SNAPSHOT_COLUMNS
    assert len(back["d"]) == 49
    assert all(len(col) == len(back["z"]) for col in back["d"])
    dom = back["d"][back["f"].index("dom")]
    assert dom[back["z"].index("00501")] == 0
    assert dom[back["z"].index("07002")] == back["null_sentinel"] == serialize.NULL_SENTINEL


def test_unpainted_breaks_are_refused(tmp_path, tiny_records):
    with pytest.raises(PipelineError, match="unpainted column"):
        serialize.write_snapshot(
            tiny_records, tmp_path / "x.json",
            envelope(breaks={"mlp": [1, 2, 3, 4, 5, 6]}),
        )


def test_ranges_are_on_the_percent_scale():
    assert RANGES["avg_sale_to_list_ratio"] == (50.0, 200.0)
    assert RANGES["sold_above_list"][1] > 100


def test_range_violation_is_fatal():
    with pytest.raises(PipelineError, match="range contract violated"):
        assert_ranges({"99999": {"avg_sale_to_list_ratio": 1.0134}}, "test")


def test_bare_zip_is_required():
    with pytest.raises(PipelineError, match="not 5 digits"):
        assert_zip_format(["Zip Code: 30309"], "test")
    assert_zip_format(["30309", "00501"], "test")


def test_multipart_etag_is_not_used_for_integrity():
    assert sources.is_multipart_etag("7eac997a64afb311a4e4ac5e455bcfd3-12")
    assert not sources.is_multipart_etag("b1436909d98d5411891049c3ee882c70")


def test_download_host_allowlist():
    with pytest.raises(PipelineError, match="not allowlisted"):
        sources._check_host("https://evil.example.com/all_zips.csv", "Redfin")


def test_probe_import_does_not_load_pipeline_dependencies():
    subprocess.run(
        [sys.executable, "-c", """
import sys
import pipeline.probe

loaded = {name.split('.', 1)[0] for name in sys.modules}
heavy = loaded & {'pyarrow', 'pandas', 'numpy', 'scipy'}
assert not heavy, f'Probe must not import {sorted(heavy)}'
"""],
        cwd=ROOT, check=True,
    )


@pytest.mark.parametrize(("matches", "force", "unchanged"), [
    (True, False, True),
    (False, False, False),
    (True, True, False),
])
def test_probe_decision_and_receipt(tmp_path, monkeypatch, matches, force, unchanged):
    probes = {"redfin": {"etag": "redfin"}, "zhvi": {"etag": "zhvi"}}
    monkeypatch.setattr(sources, "probe", lambda url, label: probes[label])
    fingerprints = {label: sources.fingerprint(info) for label, info in probes.items()}
    previous = fingerprints if matches else {**fingerprints, "redfin": "older"}
    manifest = tmp_path / "manifest.json"
    write_json(manifest, {"fingerprints": previous})

    assert probe.check(manifest, force=force) == (probes, fingerprints, unchanged)

    build = tmp_path / "build"
    monkeypatch.setattr(probe, "BUILD", build)
    monkeypatch.setattr(probe, "LIVE_MANIFEST", manifest)
    monkeypatch.setenv("FORCE_REBUILD", "true" if force else "false")
    assert probe.main() == 0
    report = read_json(build / "s0_probe_report.json")
    assert report.pop("at")
    assert report == {
        "stage": "s0_probe", "status": "ok", "probes": probes, "fingerprints": fingerprints,
        **({"unchanged": True} if unchanged else {}),
    }


def test_the_probed_header_parses_to_the_same_names_pyarrow_reads():
    header = feed_header(SAMPLE)
    quoted = ",".join(f'"{c}"' for c in header)
    assert sources.probe_header({"header": quoted}) == header
    # Unquoted files parse the same way, and an empty probe is empty rather than [''].
    assert sources.probe_header({"header": "A,B,C"}) == ["A", "B", "C"]
    assert sources.probe_header({"header": ""}) == []
    # End to end: the quoted live-shaped header must bind.
    assert resolve(sources.probe_header({"header": quoted}), PipelineError).level


def test_stale_period_warns_but_does_not_refuse_to_publish(assembled):
    period = (date.today() - timedelta(days=60)).isoformat()
    report = serialize.validate(assembled, period, period)
    assert report["period_age_days"]["redfin"] > serialize.STALE_WARN_DAYS


def _recent_month_end(months):
    return months_back(date.today(), months + 1).isoformat()


def test_one_month_apart_warns_but_still_publishes(assembled):
    report = serialize.validate(assembled, _recent_month_end(0), _recent_month_end(1))
    assert report["period_gap_months"] == 1


@pytest.mark.parametrize("redfin_period,zhvi_period,error", [
    pytest.param("2020-01-01", "2020-01-01", "stopped, not merely slipped", id="stale"),
    pytest.param(_recent_month_end(0), _recent_month_end(2), "broken feed, not a late one", id="gap"),
])
def test_invalid_release_periods_are_fatal(assembled, redfin_period, zhvi_period, error):
    with pytest.raises(PipelineError, match=error):
        serialize.validate(assembled, redfin_period, zhvi_period)


def test_zcta_meta_loads_and_is_keyed_by_zip():
    meta = dim.load(ROOT / "public" / "data" / "zcta-meta.csv")
    assert len(meta) > 30_000
    assert "00601" in meta
    assert set(meta["00601"]) == {"city", "county", "state", "metro", "lat", "lng"}


def test_counties_carry_their_official_names():
    # The panel prints these as they are. "Orleans" would lose its Parish, and "Baltimore" is two places.
    kinds = ("County", "Parish", "Borough", "Area", "Municipality", "Region", "Municipio", "Island", "city")
    bare = {r["county"] for r in dim.load(ROOT / "public" / "data" / "zcta-meta.csv").values()
            if not r["county"].endswith(kinds)}
    assert bare == {"District of Columbia", "Carson City"}


def test_zhvi_changes():
    months = [months_back(date(2026, 7, 31), n).isoformat() for n in range(12, -1, -1)]
    header = "RegionID,RegionName," + ",".join(months) + "\n"
    good = "1,30309," + ",".join(["100"] * 12) + ",110\n"
    missing = "1,30309,0," + ",".join(["100"] * 10) + ",,110\n"
    other = "2,601," + ",".join(["100"] * 12) + ",110\n"
    out, period = zhvi.process(*zhvi.read((header + good).encode()))
    assert period == "2026-07-31"
    assert out["30309"] == {"zhvi": 110, "zhvi_mom": 10.0, "zhvi_yoy": 10.0}
    out, _ = zhvi.process(*zhvi.read((header + missing + other).encode()))
    assert out["30309"] == {"zhvi": 110, "zhvi_mom": None, "zhvi_yoy": None}
    assert out["00601"]["zhvi_yoy"] == 10.0


def test_zhvi_panel_is_long_and_drops_nulls(tmp_path):
    csv = ("RegionID,RegionName,2026-06-30,2026-07-31\n"
           "1,601,,100\n"
           "2,30309,200,210\n").encode()
    report = zhvi.write_panel(*zhvi.read(csv), tmp_path / "zhvi-panel.parquet")
    assert report["rows"] == 3 and report["zips"] == 2 and report["months"] == 2
    assert report["vintage"] == "2026-07-31"


def test_30309_reports_the_all_residential_truth(ingested):
    """30309's aggregate was 402,500 over 146 sales; the old build picked 360,000."""
    import csv
    rows = [r for r in csv.DictReader(SAMPLE.open(encoding="utf-8"))
            if r["REGION NAME"] == "30309" and r["PERIOD END"] == "2026-05-31"]
    assert len(rows) == 1, (
        f"{len(rows)} rows for (30309, 2026-05-31) — a breakout dimension has "
        f"returned and every reduction in this pipeline is now picking arbitrarily"
    )
    row = rows[0]
    assert coerce("median_sale_price", row["MEDIAN SALE PRICE NSA ($)"]) == 402_500
    assert coerce("homes_sold", row["HOMES SOLD"]) == 146

    # And the number the broken pipeline published is not reachable from this row.
    assert coerce("median_sale_price", row["MEDIAN SALE PRICE NSA ($)"]) != 360_000


def test_every_fixture_zip_has_exactly_one_row_per_period():
    import csv
    from collections import Counter
    counts = Counter(
        (r["REGION NAME"], r["PERIOD END"])
        for r in csv.DictReader(SAMPLE.open(encoding="utf-8"))
    )
    dupes = {k: v for k, v in counts.items() if v > 1}
    assert not dupes, f"duplicate (ZIP, period) keys: {dupes}"


def test_diff_refuses_a_build_whose_statistics_have_not_run(latest):
    with pytest.raises(PipelineError, match="statistics stages have not run"):
        serialize.diff(None, assemble_records(latest, simple=True))


def test_rebuilding_the_same_data_reports_no_change_even_with_period_end(published, decoded):
    report = serialize.diff(published, decoded)
    assert report["status"] == serialize.DIFF_COMPARED
    assert report["zips"]["changed"] == 0
    assert report["data_points"] == 0
    assert report["by_column"] == {}
    assert all("period_end" not in r for r in decoded.values())

    for r in decoded.values():
        r["period_end"] = "1999-12-31"
    assert serialize.diff(published, decoded)["data_points"] == 0


def test_one_moved_cell_is_one_zip_and_one_point(published, decoded):
    victim = sorted(decoded)[0]
    decoded[victim]["median_sale_price"] = (decoded[victim]["median_sale_price"] or 0) + 1000
    decoded[victim]["city"] = "Renamed"

    report = serialize.diff(published, decoded)
    assert report["zips"]["changed"] == 1
    assert report["data_points"] == 2
    assert report["by_column"] == {"ci": 1, "msp": 1}


def test_added_and_removed_zips_are_counted_separately(published, decoded):
    del decoded[sorted(decoded)[0]]
    decoded["99999"] = {k: None for k in serialize.SOURCE_KEYS}

    report = serialize.diff(published, decoded)
    assert report["zips"]["added"] == 1
    assert report["zips"]["removed"] == 1
    assert report["zips"]["changed"] == 2


def test_a_lost_scale_shows_up_as_one_column_moving_everywhere(published, decoded):
    for r in decoded.values():
        if r.get("median_ppsf") is not None:
            r["median_ppsf"] *= 100

    report = serialize.diff(published, decoded)
    assert list(report["by_column"]) == ["ppsf"]
    assert report["by_column"]["ppsf"] == report["data_points"]


def test_no_baseline_is_not_reported_as_unchanged(finished_records):
    report = serialize.diff(None, finished_records)
    assert report["status"] == serialize.DIFF_NO_BASELINE
    assert report["zips"]["changed"] == report["zips"]["total"] > 0
    assert report["data_points"] is None


def test_a_format_change_is_not_reported_as_movement(published, finished_records):
    published["version"] = serialize.VERSION - 1
    report = serialize.diff(published, finished_records)
    assert report["status"] == serialize.DIFF_FORMAT_CHANGE
    assert report["data_points"] is None


def test_unreadable_live_snapshot_is_absent_not_empty(tmp_path):
    assert serialize.read_live(tmp_path / "nope.json") is None
    broken = tmp_path / "broken.json"
    broken.write_text("{not json", encoding="utf-8")
    assert serialize.read_live(broken) is None
    truncated = tmp_path / "truncated.json"
    truncated.write_text('{"format":"domapus-snapshot"}', encoding="utf-8")
    assert serialize.read_live(truncated) is None


def test_release_digest_ignores_timestamps_but_not_values(published):
    live = published

    base = serialize.payload_digest(live)
    restamped = {**live, "built_utc": "2099-01-01T00:00:00+00:00"}
    assert serialize.payload_digest(restamped) == base, \
        "a rebuild over identical data must reproduce the digest, or every run publishes"

    moved = {**live, "d": [list(c) for c in live["d"]]}
    moved["d"][live["f"].index("msp")][0] += 1
    assert serialize.payload_digest(moved) != base


def test_paint_encode_matches_the_golden_bytes():
    from pipeline import classify, paint

    snap = read_json(ROOT / "tests" / "golden" / "snapshot_50.json")
    gold = read_json(ROOT / "tests" / "golden" / "paint_50.json")
    null = snap["null_sentinel"]

    def column(short):
        return snap["d"][snap["f"].index(short)]

    records = {z: {"rel": None if r == null else r} for z, r in zip(snap["z"], column("rel"))}
    for metric, short in serialize.PAINTED_SHORT.items():
        edges, scale = snap["breaks"][short], snap["scales"][short]
        for z, v in zip(snap["z"], column(short)):
            records[z][f"class_{metric}"] = (
                None if v == null else classify.class_of(v / scale, edges)
            )
        table = paint.encode(records, metric)
        got = {z: table[int(z)] for z in snap["z"] if table[int(z)]}
        assert got == gold["bytes"][metric], metric


def test_quantile_breaks_may_tie_and_the_empty_class_stays_empty():
    import numpy as np

    from pipeline import classify

    rng = np.random.default_rng(0)
    counts = np.concatenate([np.ones(160), rng.integers(2, 400, 840)]).astype(float)
    records = {}
    for i, c in enumerate(counts):
        rec = {m: None for m in classify.PAINTED}
        rec.update(zhvi=1e5 + i * 100, median_sale_price=1e5 + i * 100, median_ppsf=100 + i,
                   median_dom=10 + i % 90, sold_above_list=i % 100,
                   months_of_supply=1 + i % 12, active_listings=1 + i % 50,
                   homes_sold=c, rel=2)
        records[f"{i:05d}"] = rec

    out = classify.compute(records)["classing"]["homes_sold"]
    edges = out["breaks"]
    assert any(a == b for a, b in pairwise(edges)), "the sample was meant to tie"
    assert all(a <= b for a, b in pairwise(edges))
    assert sum(out["class_counts"]) == len(counts)
    tied = [i + 1 for i, (a, b) in enumerate(pairwise(edges)) if a == b]
    assert all(out["class_counts"][k] == 0 for k in tied)


def test_non_quantile_schemes_still_refuse_ties():
    from pipeline import classify
    from pipeline.contracts import PipelineError

    records = {}
    for i in range(100):
        rec = {m: 1.0 + i for m in classify.PAINTED}
        rec.update(median_sale_price=250_000.0, rel=2)
        records[f"{i:05d}"] = rec
    with pytest.raises(PipelineError):
        classify.compute(records)


def _release(computed: dict, previous: dict, previously_held: set | None):
    import numpy as np

    from pipeline import spatial

    zips = sorted(computed)
    cls = np.array([computed[z] for z in zips], dtype=np.int8)
    cls, held = spatial._apply_hysteresis(cls, zips, previous, previously_held)
    return {z: int(c) for z, c in zip(zips, cls)}, set(held)


@pytest.mark.parametrize("trajectory", [
    [(1, 1, False), (0, 1, True), (0, 0, False)],
    [(2, 2, False), (0, 2, True), (2, 2, False), (0, 2, True)],
])
def test_lisa_hysteresis_expires_and_rearms(trajectory):
    previous, held = {}, set()
    for computed, expected, hold in trajectory:
        previous, held = _release({"10001": computed}, previous, held)
        assert previous == {"10001": expected}
        assert held == ({"10001"} if hold else set())


@pytest.mark.parametrize("known,expected,held", [(None, 0, set()), (set(), 1, {"10001"})])
def test_lisa_hysteresis_holds_only_with_known_history(known, expected, held):
    assert _release({"10001": 0}, {"10001": 1}, known) == ({"10001": expected}, held)


def test_lisa_same_month_rebuild_reproduces_the_live_holds():
    from pipeline import spatial

    # Month N-1 published 10001 as HH (1). Month N computes ns and holds it.
    computed_n = {"10001": 0, "10002": 2, "10003": 0}
    live, live_held = _release(computed_n, previous={"10001": 1}, previously_held=set())
    assert live["10001"] == 1 and live_held == {"10001"}

    prev, held_in = spatial.hysteresis_inputs(live, sorted(live_held), "2026-08-31", "2026-08-31")
    assert _release(computed_n, prev, held_in) == (live, live_held)

    prev, held_in = spatial.hysteresis_inputs(live, sorted(live_held), "2026-08-31", "2026-09-30")
    pub, held = _release(computed_n, prev, held_in)
    assert pub["10001"] == 0 and held == set()

    assert spatial.hysteresis_inputs(live, None, "2026-08-31", "2026-08-31") == ({}, None)


def test_noise_measure_writes_a_tier_every_record_can_be_read_by(ingested_panel, latest, monkeypatch):
    from pipeline import noise

    panel, _ = ingested_panel
    monkeypatch.setattr(noise, "calibrate", lambda L, N: {"K": 0.5, "plateau_ratio": 1.0})
    monkeypatch.setattr(noise, "measure_per_metric", lambda *a: {})
    records = {z: dict(r) for z, r in latest.items()}
    records["99998"] = {"homes_sold": None}
    fit = noise.measure(panel, records)

    assert sum(fit["tiers"].values()) == len(records)
    assert records["99998"]["rel"] == 0 and records["99998"]["msp_rse"] is None
    for rec in records.values():
        assert rec["rel"] in (0, 1, 2, 3)
        if rec.get("homes_sold"):
            assert rec["msp_rse"] == pytest.approx(fit["K"] / rec["homes_sold"] ** 0.5, abs=1e-6)
            assert rec["rel"] == noise.tier_of(rec["msp_rse"])


def test_history_buckets_carry_full_length_series(tmp_path, ingested_panel):
    from pipeline import history

    panel, _ = ingested_panel
    zcsv = ("RegionID,RegionName,2026-06-30,2026-07-31\n"
            "1,30309,400000,410000\n").encode()
    zpanel = tmp_path / "zhvi-panel.parquet"
    zhvi.write_panel(*zhvi.read(zcsv), zpanel)

    out = tmp_path / "history"
    out.mkdir()
    (out / "9999.json").write_text("{}", encoding="utf-8")
    records = {"30309": {"f_h1": 1.0, "f_h3": 2.0, "f_h6": 3.0, "f_h12": 4.0, "f_sigma": 0.05}}
    report = history.write(panel, zpanel, records, out, q_table={})

    assert not (out / "9999.json").exists(), "last run's buckets are removed first"
    index = read_json(out / "index.json")
    assert index["zhvi_months"] == ["2026-06-30", "2026-07-31"]
    bucket = read_json(out / "3030.json")
    rec = bucket["zips"]["30309"]
    assert len(rec["msp"]) == len(index["periods"]) == report["periods"] == 13
    assert rec["zhvi"] == [400000, 410000]
    assert rec["f"] == [1.0, 2.0, 3.0, 4.0] and rec["sig"] == 500
    assert all(len(p.stem) == 4 for p in out.glob("*.json") if p.stem != "index")


def _spatial_records():
    import numpy as np

    rng = np.random.default_rng(1)
    records = {}
    for r in range(20):
        for c in range(20):
            hot = r < 5 and c < 5
            records[f"{r:02d}{c:03d}"] = {
                "lat": 40.0 + r * 0.05, "lng": -90.0 + c * 0.05, "rel": 2, "homes_sold": 30,
                "median_sale_price": float((2_000_000 if hot else 200_000) * rng.uniform(0.9, 1.1)),
            }
    records["99999"] = {"lat": 40.1, "lng": -89.9, "rel": 0, "homes_sold": 2,
                        "median_sale_price": 5_000_000.0}
    return records


def test_spatial_run_finds_the_cluster_and_skips_thin_zips():
    from pipeline import spatial

    records = _spatial_records()
    report = spatial.run(records)
    hot = [z for z in records if z != "99999" and int(z[:2]) < 5 and int(z[2:]) < 5]

    assert report["n"] == 400, "the thin ZIP must not enter the graph"
    assert records["99999"]["lisa"] is None
    assert sum(records[z]["lisa"] == 1 for z in hot) >= 20, "the expensive corner is HH"
    assert report["held"] == [] and report["class_counts"]["HH"] >= 20

    again = _spatial_records()
    spatial.run(again)
    assert {z: r["lisa"] for z, r in again.items()} == {z: r["lisa"] for z, r in records.items()}, \
        "seeded permutations: a rebuild over the same input must reproduce the classes"


def test_a_zip_without_near_neighbours_gets_no_verdict_and_no_hold():
    from pipeline import spatial

    records = _spatial_records()
    records["88888"] = {"lat": 47.0, "lng": -110.0, "rel": 2, "homes_sold": 40,
                        "median_sale_price": 3_000_000.0}
    quiet = next(z for z in records if z == "15015")
    report = spatial.run(records, previous={"88888": 4, quiet: 1}, previously_held=set())
    assert report["n"] == 400 and report["too_far_zips"] == 1
    assert records["88888"]["lisa"] is None
    assert report["held"] == [quiet] and records[quiet]["lisa"] == 1
    shown = sum(n for name, n in report["class_counts"].items() if name != "ns")
    assert report["bh_significant"] == shown - 1, "a hold is last month's verdict, not a new one"


def test_a_row_of_blanks_is_not_sales_data():
    zips = ["70112", "75001"]
    redfin_rows = {"70112": {"period_end": "2026-11-30", "median_sale_price": None},
                   "75001": {"period_end": "2026-11-30", "homes_sold": 3}}
    _, _, coverage = serialize.assemble(metadata(zips), zillow_records(zips), redfin_rows)
    assert (coverage["zhvi_only"], coverage["both"]) == (1, 1)


def test_spatial_run_refuses_a_graph_it_cannot_build():
    from pipeline import spatial
    from pipeline.contracts import PipelineError

    records = dict(list(_spatial_records().items())[:30])
    with pytest.raises(PipelineError, match="rankable"):
        spatial.run(records)


def test_closed_form_ar1_matches_statsmodels():
    # Statsmodels was 1,245x slower per series. Compare the recursion at the fitted parameters.
    import numpy as np
    from statsmodels.tsa.statespace.sarimax import SARIMAX

    from pipeline import forecast

    # Three ZIPs with different growth persistence, on the log level scale `fit` expects.
    rng = np.random.default_rng(7)
    T = 120
    LZ = np.empty((T, 3))
    for j, (rho, mu) in enumerate(((0.3, 0.002), (0.7, 0.004), (0.9, 0.001))):
        g = np.empty(T - 1)
        g[0] = mu
        for t in range(1, T - 1):
            g[t] = mu + rho * (g[t - 1] - mu) + rng.normal(0, 0.002)
        LZ[:, j] = np.log(200_000.0) + np.concatenate(([0.0], np.cumsum(g)))

    out = forecast.fit(LZ)
    growth = np.diff(LZ, axis=0)

    for j in range(3):
        mu, rho, sigma = out["mu"][j], out["rho"][j], out["sigma"][j]
        # SARIMAX trend="c" parameterises as g_t = intercept + rho*g_{t-1} + e,
        # so the intercept is mu*(1 - rho). sigma2 does not move a point forecast.
        res = SARIMAX(growth[-forecast.W:, j], order=(1, 0, 0), trend="c").filter(
            np.array([mu * (1.0 - rho), rho, sigma**2])
        )
        # Growth forecasts accumulate onto the last observed log level.
        expected = LZ[-1, j] + np.cumsum(res.forecast(max(forecast.HORIZONS)))
        for i, h in enumerate(forecast.HORIZONS):
            assert out["f"][i, j] == pytest.approx(expected[h - 1], abs=1e-9), (
                f"horizon {h}, column {j}: closed form {out['f'][i, j]} vs "
                f"statsmodels {expected[h - 1]}"
            )
