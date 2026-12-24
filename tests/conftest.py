import csv
import json
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

PINNED = Path(__file__).resolve().parent.parent / ".python-version"


def pytest_configure(config):
    want = tuple(int(p) for p in PINNED.read_text(encoding="utf-8").strip().split(".")[:2])
    have = sys.version_info[:2]
    if have != want:
        raise pytest.UsageError(
            f"pipeline tests need Python {'.'.join(map(str, want))} (.python-version), "
            f"this is {'.'.join(map(str, have))}. On Windows: py -{'.'.join(map(str, want))} -m pytest"
        )


ROOT = PINNED.parent
FIXTURES = ROOT / "tests" / "fixtures"
SAMPLE = FIXTURES / "redfin_sample.csv"
SAMPLE_2026_08 = FIXTURES / "redfin_sample_2026_08.csv"


def feed_header(path):
    with path.open(encoding="utf-8", newline="") as stream:
        return next(csv.reader(stream))


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")


def month_end(day: date) -> date:
    return (day.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)


def months_back(end: date, count: int) -> date:
    year, month = divmod(end.year * 12 + end.month - 1 - count, 12)
    return month_end(date(year, month + 1, 1))


def metadata(zips, **fields):
    base = {"city": "Testville", "county": "Test", "state": "NY", "metro": "Test",
            "lat": 40.0, "lng": -74.0}
    return {z: {**base, **fields} for z in zips}


def zillow_records(zips):
    return {z: {"zhvi": 500_000, "zhvi_mom": 0.5, "zhvi_yoy": 3.0} for z in zips}


def price_records(n, price, listing=None, ppsf=200.0, zhvi=400_000.0, sold=20):
    return {
        f"{10_000 + i:05d}": {
            "median_sale_price": price,
            "median_list_price": listing if listing is not None else price,
            "median_ppsf": ppsf, "zhvi": zhvi, "homes_sold": sold,
        }
        for i in range(n)
    }


def write_panel(path, **columns):
    import pyarrow as pa
    import pyarrow.parquet as pq

    pq.write_table(pa.table(columns), path)
    return path


class Response:
    def __init__(self, body, etag, url=None):
        from pipeline.sources import ZHVI_URL

        self.url = url or ZHVI_URL
        self.content = body
        self.headers = {"ETag": etag, "Content-Length": str(len(body))}

    def raise_for_status(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def iter_content(self, chunk_size):
        yield self.content


@pytest.fixture(scope="module")
def ingested_panel(tmp_path_factory):
    from pipeline import redfin

    path = tmp_path_factory.mktemp("panel") / "panel.parquet"
    return path, redfin.ingest(SAMPLE, path)


@pytest.fixture(scope="module")
def ingested(ingested_panel):
    return ingested_panel[1]


@pytest.fixture(scope="module")
def latest(ingested):
    from pipeline import redfin

    return redfin.latest_records(ingested[1])


def assemble_records(latest, *, zips=None, simple=False, with_zhvi=True):
    from pipeline import serialize

    zips = latest if zips is None else zips
    meta = metadata(zips, metro="Test, NY metro area")
    if simple:
        meta = metadata(zips, city="X", county="Y", metro=None, lat=1.0, lng=-2.0)
    return serialize.assemble(meta, zillow_records(zips) if with_zhvi else {}, latest)[0]


def envelope(**fields):
    return {
        "built_utc": "2026-09-05T00:00:00Z", "period_start": "2026-05-01",
        "period_end": "2026-07-31", "frequency": "Rolling 3 Months",
        "vintage": "2026-08-03", "zhvi_month": "2026-07-31",
        "classes": 7, "breaks": {}, "classing": {}, **fields,
    }


@pytest.fixture
def assembled(latest):
    return assemble_records(latest)


@pytest.fixture
def tiny_records(latest):
    return assemble_records(latest, zips=["00501", "07002", "30309"], simple=True, with_zhvi=False)


@pytest.fixture
def finished_records(latest):
    records = assemble_records(latest, simple=True)
    for i, rec in enumerate(records.values()):
        rec.update(msp_rse=0.05, rel=2, lisa=i % 5, f_h12=500_000, f_sigma=0.01, f_tier=3)
    return records


@pytest.fixture
def published(tmp_path, finished_records):
    from pipeline import serialize

    path = tmp_path / "live.json"
    serialize.write_snapshot(finished_records, path, envelope())
    return serialize.read_live(path)


@pytest.fixture
def decoded(published):
    from pipeline import serialize

    return serialize.decode_live(published)[1]
