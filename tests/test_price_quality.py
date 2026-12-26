import csv
import json

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import pytest

from conftest import SAMPLE, metadata, zillow_records, write_panel, read_json

from pipeline import changes, classify, history, paint, redfin, serialize
from pipeline.contracts import ODD_ABOVE, PipelineError, RANGES
from pipeline.units import LEVEL_HEADERS, READ_COLUMNS, YOY_HEADERS, resolve


@pytest.fixture
def binding():
    return resolve(READ_COLUMNS, PipelineError)


def price_table(values, metric="median_sale_price", period="2026-09-30"):
    count = len(values)
    columns = {"PERIOD END": [period] * count,
               "REGION NAME": [f"{i:05d}" for i in range(count)]}
    for key in redfin.PRICE_METRICS:
        columns[LEVEL_HEADERS[key][0]] = values if key == metric else [10_000.0] * count
        columns[YOY_HEADERS[key][0]] = [5.0] * count
    return pa.table(columns)


@pytest.mark.parametrize("metric", redfin.PRICE_METRICS)
@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), -float("inf"), 1e10])
def test_sparse_invalid_prices_and_their_yoy_are_null(metric, bad, binding):
    lo, hi = RANGES[metric]
    values = [bad, lo, hi, *([10_000.0] * 997), None]
    quality = {}
    clean = redfin._clean_prices(price_table(values, metric), binding, quality)
    assert clean[LEVEL_HEADERS[metric][0]].to_pylist() == [None, *values[1:]]
    assert clean[YOY_HEADERS[metric][0]][0].as_py() is None
    assert clean[YOY_HEADERS[metric][0]][1].as_py() == 5.0
    report = redfin._price_quality_report(quality)
    assert report["invalid_cells"] == 1
    assert report["affected"][0]["observed"] == 1000
    json.dumps(report, allow_nan=False)


@pytest.mark.parametrize("values", [
    [1.0] + [200_000.0] * 998,
    [1.0] + [None] * 999,
    [200.0] * 1000,
])
def test_excess_invalid_share_fails_even_with_many_nulls(values, binding):
    quality = {}
    redfin._clean_prices(price_table(values), binding, quality)
    with pytest.raises(PipelineError, match="price quarantine exceeds 0.1%.*"):
        redfin._price_quality_report(quality)


def test_quality_is_independent_of_csv_batch_boundaries(binding):
    table = price_table([800.0] + [200_000.0] * 999)
    whole, split = {}, {}
    redfin._clean_prices(table, binding, whole)
    for offset, size in [(0, 1), (1, 499), (500, 500)]:
        redfin._clean_prices(table.slice(offset, size), binding, split)
    assert redfin._price_quality_report(whole) == redfin._price_quality_report(split)


def test_clean_months_cannot_dilute_a_bad_month(binding):
    quality = {}
    redfin._clean_prices(price_table([1.0] + [200_000.0] * 998), binding, quality)
    redfin._clean_prices(price_table([200_000.0] * 10_000, period="2026-08-31"), binding, quality)
    with pytest.raises(PipelineError, match="median_sale_price 2026-09-30: 1/999"):
        redfin._price_quality_report(quality)


def odd_table(metric, value, period="2026-09-30", count=100):
    columns = {"PERIOD END": [period] * count, "REGION NAME": [f"{i:05d}" for i in range(count)]}
    for key, limit in ODD_ABOVE.items():
        columns[LEVEL_HEADERS[key][0]] = [value if key == metric else None, float(limit),
                                          *[limit / 2] * (count - 2)]
        columns[YOY_HEADERS[key][0]] = [5.0] * count
    return pa.table(columns)


@pytest.mark.parametrize("metric", ODD_ABOVE)
def test_an_odd_value_is_kept_for_display_and_used_by_nothing(metric, binding):
    odd, tally = {}, {}
    value = float(ODD_ABOVE[metric] * 2)
    for period in ("2026-09-30", "2026-08-31"):
        clean = redfin._set_odd_aside(odd_table(metric, value, period), binding, "2026-09-30", odd, tally)
        assert clean[LEVEL_HEADERS[metric][0]].to_pylist()[:2] == [None, ODD_ABOVE[metric]]
        assert clean[YOY_HEADERS[metric][0]].to_pylist()[:2] == [None, 5.0]
    assert odd == {metric: {"00000": value}}, "only the latest month is shown"
    redfin._check_odd_share(tally)


def test_a_month_full_of_odd_values_is_a_units_change(binding):
    tally = {}
    redfin._set_odd_aside(odd_table("median_dom", 5_000.0, count=20), binding, "2026-09-30", {}, tally)
    with pytest.raises(PipelineError, match="median_dom 2026-09-30: 1/20 above 1,095"):
        redfin._check_odd_share(tally)


def test_optional_yoy_and_all_null_prices_remain_supported():
    header = YOY_HEADERS["median_sale_price"][0]
    table = price_table([None] * 1000, metric="median_ppsf").drop([header])
    price_header = LEVEL_HEADERS["median_sale_price"][0]
    table = table.set_column(table.schema.get_field_index(price_header), price_header,
                             pa.array([1.0] + [10_000.0] * 999))
    binding = resolve([h for h in READ_COLUMNS if h != header], PipelineError)
    quality = {}
    clean = redfin._clean_prices(table, binding, quality)
    assert clean[LEVEL_HEADERS["median_ppsf"][0]].null_count == 1000
    assert clean[price_header][0].as_py() is None
    assert redfin._price_quality_report(quality)["invalid_cells"] == 1


def write_feed(path, *, corrupt=False):
    with SAMPLE.open(newline="", encoding="utf-8") as stream:
        reader = csv.DictReader(stream)
        headers = reader.fieldnames
        templates = [row for row in reader if row["REGION NAME"] == "07002"]
    zips = ["39176", "62927", "79097", "58580"] + [f"{i:05d}" for i in range(2996)]
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=headers)
        writer.writeheader()
        for month, template in enumerate(templates):
            for i, zip_code in enumerate(zips):
                row = {**template, "REGION NAME": zip_code}
                if month == 0:
                    if corrupt or i < 3:
                        row[LEVEL_HEADERS["median_sale_price"][0]] = [800, 1, 319][i % 3]
                    if i < 3:
                        row[LEVEL_HEADERS["median_ppsf"][0]] = [0.45, 0.0, 0.08][i]
                    if i == 3:
                        row[LEVEL_HEADERS["median_list_ppsf"][0]] = 0.14
                if month == 12 and i == 4:
                    row[LEVEL_HEADERS["median_sale_price"][0]] = 1
                writer.writerow(row)
    return zips


def test_reported_october_failure_is_safe_through_history_and_changes(tmp_path, monkeypatch):
    feed, panel = tmp_path / "feed.csv", tmp_path / "panel.parquet"
    zips = write_feed(feed)
    monkeypatch.setattr(redfin, "BLOCK_SIZE", 1 << 20)
    # The fixture has fixed October dates; freshness is tested in test_pipeline.py.
    monkeypatch.setattr(serialize, "MAX_PERIOD_AGE_DAYS", 10_000)
    report, rows = redfin.ingest(feed, panel)
    quality = report["price_quality"]
    assert quality["invalid_cells"] == 8
    assert {s["zip"] for e in quality["affected"] for s in e["samples"]} >= {
        "39176", "62927", "79097", "58580",
    }
    latest = redfin.latest_records(rows)
    records, period, _ = serialize.assemble(metadata(zips), zillow_records(zips), latest)
    changes.recompute(panel, records, period)
    serialize.validate(records, period, period)
    for zip_code in zips[:3]:
        for metric in ("median_sale_price", "median_ppsf"):
            assert records[zip_code][metric] is None
            assert records[zip_code][f"{metric}_yoy"] is None
        assert records[zip_code]["homes_sold"] == 102
    assert records["58580"]["median_list_ppsf"] is None
    assert records["58580"]["median_sale_price"] == 649856
    assert records[zips[4]]["median_sale_price"] == 649856
    assert records[zips[4]]["median_sale_price_yoy"] is None
    assert records[zips[5]]["median_sale_price_yoy"] is not None
    classify.assign(records, {"median_sale_price": [100_000 * i for i in range(1, 14)]})
    painted = paint.encode(records, "median_sale_price")
    assert all(painted[int(z)] == 0 for z in zips[:3])
    assert painted[int(zips[3])] != 0

    zhvi_panel = write_panel(tmp_path / "zhvi.parquet", zip=[zips[0]], month=[period], zhvi=[500_000.0])
    out = tmp_path / "history"
    history.write(panel, zhvi_panel, records, out, {})
    current = read_json(out / "3917.json")["zips"]["39176"]
    assert current["msp"][-1] is None
    assert current["hs"][-1] == 102
    prior = read_json(out / "0000.json")["zips"][zips[4]]
    assert prior["msp"][0] is None
    assert prior["msp"][-1] == 649856
    raw = pq.read_table(panel)
    newest = raw.filter(pc.equal(raw["period_end"], period))
    assert newest["median_sale_price"].null_count == 3


def test_widespread_corruption_cannot_return_a_successful_ingest(tmp_path):
    feed = tmp_path / "feed.csv"
    write_feed(feed, corrupt=True)
    with pytest.raises(PipelineError, match="median_sale_price.*3000/3000"):
        redfin.ingest(feed, tmp_path / "panel.parquet")
