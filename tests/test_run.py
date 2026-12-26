import csv
import hashlib
import shutil
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pytest

from conftest import (
    ROOT, SAMPLE_2026_08, Response, feed_header, month_end, months_back, read_json, write_json,
)

import pipeline.__main__ as main
from pipeline import serialize, sources

PERIODS = 16
ZHVI_MONTHS = 96
K = 0.6
URL_LABEL = {sources.REDFIN_URL: "redfin", sources.ZHVI_URL: "zhvi"}


def _denver(n: int) -> list[dict]:
    geo = {r["ZCTA5CE20"] for r in csv.DictReader(
        (ROOT / "public" / "data" / "zcta-geom.csv").open(encoding="utf-8"))}
    rows = [r for r in csv.DictReader((ROOT / "public" / "data" / "zcta-meta.csv").open(encoding="utf-8"))
            if r["metro"] == "Denver, CO" and r["zcta"] in geo]
    return rows[:n]


def _levels(rng, meta):
    lat = np.array([float(r["lat"]) for r in meta])
    lng = np.array([float(r["lng"]) for r in meta])
    gradient = 0.5 * (lat - lat.mean()) / lat.std() + 0.3 * (lng - lng.mean()) / lng.std()
    base = {}
    for i, r in enumerate(meta):
        base[r["zcta"]] = {
            "n": int(np.exp(rng.uniform(np.log(8), np.log(320)))),
            "mu": np.log(600_000) + gradient[i] + rng.normal(0, 0.1),
            "sqft": rng.uniform(1_100, 2_600),
            "dom": rng.uniform(8, 80),
            "s2l": rng.uniform(96, 104),
            "abv": rng.uniform(5, 65),
            "om2": rng.uniform(10, 60),
        }
    out = []
    for t in range(PERIODS):
        row = {}
        for z, b in base.items():
            n = max(1, int(round(b["n"] * rng.uniform(0.85, 1.15))))
            msp = int(round(np.exp(b["mu"] + 0.003 * t + rng.normal(0, K / np.sqrt(n)))))
            inv = max(1, int(round(n * rng.uniform(0.7, 1.4))))
            row[z] = {
                "homes_sold": n,
                "median_sale_price": msp,
                "median_ppsf": round(msp / b["sqft"], 2),
                "median_dom": int(round(b["dom"] * rng.uniform(0.8, 1.2))),
                "avg_sale_to_list_ratio": round(b["s2l"] + rng.normal(0, 0.5), 2),
                "sold_above_list": round(min(99.0, max(0.0, b["abv"] + rng.normal(0, 3))), 1),
                "new_listings": max(1, int(round(n * rng.uniform(1.1, 1.5)))),
                "active_listings": max(1, int(round(n * rng.uniform(2.0, 3.0)))),
                "inventory": inv,
                "pending_sales": max(1, int(round(n * rng.uniform(0.9, 1.2)))),
                "median_list_price": int(round(msp * rng.uniform(1.0, 1.08))),
                "median_list_ppsf": round(msp / b["sqft"] * rng.uniform(1.0, 1.08), 2),
                "months_of_supply": round(inv / (n / 3), 1),
                "off_market_in_two_weeks": round(min(99.0, b["om2"] + rng.normal(0, 3)), 2),
            }
        out.append(row)
    return out


# Independent of the production bindings, with the 2026-08 supply scale.
HEADERS = [
    ("homes_sold", "HOMES SOLD", "HOMES SOLD YOY (%)", "pct"),
    ("median_sale_price", "MEDIAN SALE PRICE NSA ($)", "MEDIAN SALE PRICE NSA YOY (%)", "pct"),
    ("median_dom", "MEDIAN DAYS ON MARKET (DAYS)", "MEDIAN DAYS ON MARKET YOY (DAYS)", "days"),
    ("avg_sale_to_list_ratio", "AVERAGE SALE TO LIST RATIO (%)",
     "AVERAGE SALE TO LIST RATIO YOY (PPTS)", "ppts"),
    ("sold_above_list", "SHARE SOLD ABOVE ORIGINAL LIST (%)",
     "SHARE SOLD ABOVE ORIGINAL LIST YOY (PPTS)", "ppts"),
    ("new_listings", "NEW LISTINGS", "NEW LISTINGS YOY (%)", "pct"),
    ("active_listings", "ACTIVE LISTINGS", "ACTIVE LISTINGS YOY (%)", "pct"),
    ("inventory", "INVENTORY", "INVENTORY YOY (%)", "pct"),
    ("pending_sales", "PENDING SALES", "PENDING SALES YOY (%)", "pct"),
    ("median_list_price", "MEDIAN NEW LISTING PRICE ($)", "MEDIAN NEW LISTING PRICE YOY (%)", "pct"),
    ("median_list_ppsf", "MEDIAN NEW LISTING PRICE PER SQ.FT. ($)",
     "MEDIAN NEW LISTING PRICE PER SQ.FT. YOY (%)", "pct"),
    ("median_ppsf", "MEDIAN SALE PRICE PER SQ.FT. ($)", "MEDIAN SALE PRICE PER SQ.FT. YOY (%)", "pct"),
    ("months_of_supply", "MONTHS OF SUPPLY", "MONTHS OF SUPPLY YOY (%)", "mos_x100"),
    ("off_market_in_two_weeks", "PERCENT OFF MARKET IN TWO WEEKS (%)",
     "PERCENT OFF MARKET IN TWO WEEKS YOY (PPTS)", "ppts"),
]


def _yoy(kind: str, now, before) -> str:
    if kind == "pct":
        return f"{(now / before - 1.0) * 100.0:.2f}"
    if kind == "ppts":
        return f"{now - before:.2f}"
    if kind == "days":
        return f"{now - before:.0f}"
    return f"{(now - before) * 100.0:.2f}"


def _write_month(d: Path, header, zips, levels, zhvi, latest: date, keep: int) -> dict:
    ends = [months_back(latest, PERIODS - 1 - t) for t in range(keep)]
    newest = ends[-1]
    redfin_csv = d / f"redfin-{newest:%Y-%m}.csv"
    with redfin_csv.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        # Newest first, as the feed ships it; ingest refuses any other order.
        for t, end in reversed(list(enumerate(ends))):
            begin = months_back(end, 2).replace(day=1)
            for i, z in enumerate(zips):
                cells = {
                    "LAST UPDATED": (newest + timedelta(days=3)).isoformat(),
                    "FREQUENCY": "Rolling 3 Months",
                    "PERIOD BEGIN": begin.isoformat(), "PERIOD END": end.isoformat(),
                    "REGION ID": str(9000 + i), "REGION TYPE": "Zip", "REGION NAME": z,
                    "METRO": "Denver, CO metro area",
                }
                for key, level, yoy, kind in HEADERS:
                    cells[level] = str(levels[t][z][key])
                    cells[yoy] = (_yoy(kind, levels[t][z][key], levels[t - 12][z][key])
                                  if t >= 12 else "NA")
                w.writerow([cells.get(h, "NA") for h in header])

    months = ZHVI_MONTHS - (PERIODS - keep)
    zhvi_csv = d / f"zhvi-{newest:%Y-%m}.csv"
    with zhvi_csv.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["RegionID", "RegionName",
                    *(months_back(newest, months - 1 - m).isoformat() for m in range(months))])
        for i, z in enumerate(zips):
            w.writerow([str(7000 + i), z, *(f"{x:.0f}" for x in zhvi[z][:months])])
    return {"redfin": redfin_csv, "zhvi": zhvi_csv}


@pytest.fixture(scope="module")
def release(tmp_path_factory) -> dict:
    """Use real Denver ZCTAs and recent synthetic panels so freshness checks keep working."""
    d = tmp_path_factory.mktemp("release")
    rng = np.random.default_rng(22)
    meta = _denver(60)
    zips = [r["zcta"] for r in meta]
    latest = month_end(date.today().replace(day=1) - timedelta(days=1))
    levels = _levels(rng, meta)
    zhvi = {
        z: np.exp(np.log(levels[0][z]["median_sale_price"] * 0.8)
                  + np.cumsum(rng.uniform(0.001, 0.006) + rng.normal(0, 0.004, ZHVI_MONTHS)))
        for z in zips
    }
    header = feed_header(SAMPLE_2026_08)

    with (d / "zcta-meta.csv").open("w", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(meta[0]))
        w.writeheader()
        w.writerows(meta)
    src = (ROOT / "public" / "data" / "zcta-geom.csv").read_text(encoding="utf-8").splitlines()
    keep = set(zips)
    (d / "zcta-geom.csv").write_text(
        "\n".join([src[0], *(l for l in src[1:] if l.split(",")[0] in keep)]) + "\n",
        encoding="utf-8",
    )
    return {
        "dir": d,
        "previous": _write_month(d, header, zips, levels, zhvi, latest, PERIODS - 1),
        "current": _write_month(d, header, zips, levels, zhvi, latest, PERIODS),
    }


@pytest.fixture
def site(tmp_path, release, monkeypatch) -> Path:
    public = tmp_path / "public" / "data"
    public.mkdir(parents=True)
    monkeypatch.setattr(main, "BUILD", tmp_path / "build")
    monkeypatch.setattr(main, "LIVE_SNAPSHOT", public / "zip-data.json")
    monkeypatch.setattr(main, "LIVE_MANIFEST", public / "manifest.json")
    monkeypatch.setattr(main, "ZCTA_META", release["dir"] / "zcta-meta.csv")
    monkeypatch.setattr(main, "ZCTA_GEOM", release["dir"] / "zcta-geom.csv")
    return tmp_path


def _built(site: Path) -> tuple[dict, dict]:
    build = site / "build"
    return read_json(build / "manifest.json"), read_json(build / "zip-data.json")


def _run_and_publish(site: Path, feed: dict) -> tuple[dict, dict]:
    assert main.run(feed["redfin"], feed["zhvi"], skip_probe=True) == 0
    for name in ("zip-data.json", "manifest.json"):
        shutil.copy(site / "build" / name, site / "public" / "data" / name)
    return _built(site)


@pytest.fixture
def upstream(release, monkeypatch):
    bodies = {label: path.read_bytes() for label, path in release["current"].items()}
    probes = {label: {"etag": f"{label}-2", "content_length": len(body),
                      "probe_sha256": hashlib.sha256(body[:sources.PROBE_BYTES]).hexdigest(),
                      "header": body.split(b"\n", 1)[0].decode(), "first_row": ""}
              for label, body in bodies.items()}
    monkeypatch.setattr(sources, "probe", lambda url, label: probes[URL_LABEL[url]])
    return bodies, {label: sources.fingerprint(probe) for label, probe in probes.items()}


def test_a_first_run_builds_every_stage(site, release):
    assert main.run(release["current"]["redfin"], release["current"]["zhvi"], skip_probe=True) == 0

    receipts = {p.stem.removesuffix("_report"): read_json(p)["status"]
                for p in (site / "build").glob("*_report.json")}
    assert receipts == {s: "ok" for s in (
        "s0_probe", "s1_acquire", "s2_ingest", "s3_assemble", "s4_gate", "s5_noise",
        "s5b_forecast", "s5c_spatial", "s6_classify", "s7_paint", "s8_history")}

    manifest, snap = _built(site)
    ingest = read_json(site / "build" / "s2_ingest_report.json")
    quality = manifest["redfin"]["price_quality"]
    assert quality["invalid_cells"] == ingest["redfin"]["price_quality"]["invalid_cells"]
    assert quality["latest_affected"] == [
        e for e in ingest["redfin"]["price_quality"]["affected"]
        if e["period"] == manifest["redfin"]["period_end"]
    ]
    assert "affected" not in quality
    assert manifest["redfin"]["odd_values"] == ingest["redfin"]["odd_values"]
    # No live release: nothing to compare against, so it publishes.
    assert manifest["content_changed"] is True and manifest["previous_content_digest"] is None
    for asset in manifest["assets"]["paint"].values():
        assert (site / "build" / asset["file"]).exists()
    assert snap["f"] == serialize.SNAPSHOT_COLUMNS
    assert len(snap["z"]) == 60


def test_override_reason_reaches_manifest_verbatim(site, release):
    _, snapshot = _run_and_publish(site, release["previous"])
    price_column = snapshot["f"].index("msp")
    snapshot["d"][price_column] = [value // 100 for value in snapshot["d"][price_column]]
    write_json(main.LIVE_SNAPSHOT, snapshot)
    reason = '  Fixture correction: "$(printf unsafe)"\nSecond line: \'quoted\' \\ path  '

    assert main.run(release["current"]["redfin"], release["current"]["zhvi"],
                    skip_probe=True, override_gate=True, override_reason=reason) == 0

    manifest, _ = _built(site)
    receipt = read_json(site / "build" / "s4_gate_report.json")
    assert manifest["gate"]["failures"]
    assert manifest["gate"]["overridden"] is True
    assert manifest["gate"]["reason"] == receipt["reason"] == reason


def test_a_same_month_rebuild_keeps_the_holds_and_the_digest(site, release):
    _run_and_publish(site, release["previous"])
    manifest, snap = _run_and_publish(site, release["current"])
    held = manifest["spatial"]["held"]
    assert held, "the fixture no longer produces a hold, so this test proves nothing"

    assert main.run(release["current"]["redfin"], release["current"]["zhvi"], skip_probe=True) == 0
    again, rebuilt = _built(site)
    assert again["spatial"]["held"] == held
    lisa = serialize.SNAPSHOT_COLUMNS.index("lisa")
    assert rebuilt["d"][lisa] == snap["d"][lisa]
    assert again["content_digest"] == manifest["content_digest"]
    assert again["content_changed"] is False


def test_an_unchanged_upstream_exits_before_downloading(site, upstream, monkeypatch):
    _, fingerprints = upstream
    write_json(main.LIVE_MANIFEST, {"fingerprints": fingerprints})

    def no_download(*args, **kwargs):
        pytest.fail("the run tried to download")

    monkeypatch.setattr(sources, "download", no_download)
    monkeypatch.setattr(sources, "fetch_bytes", no_download)
    assert main.run(None, None, skip_probe=False) == 0
    assert [p.name for p in (site / "build").iterdir()] == ["s0_probe_report.json"]
    s0 = read_json(site / "build" / "s0_probe_report.json")
    assert s0["unchanged"] is True


@pytest.mark.parametrize("local", [set(), {"redfin"}, {"zhvi"}, {"redfin", "zhvi"}])
def test_acquired_release_identity_matches_only_remote_inputs(site, release, upstream, monkeypatch, local):
    bodies, fingerprints = upstream
    write_json(main.LIVE_MANIFEST, {"fingerprints": {"redfin": "older", "zhvi": "older"}})

    def get(url, **kwargs):
        label = URL_LABEL[url]
        assert label not in local
        return Response(bodies[label], f'"{label}-2"', url)

    monkeypatch.setattr(sources.requests, "get", get)
    assert main.run(release["current"]["redfin"] if "redfin" in local else None,
                    release["current"]["zhvi"] if "zhvi" in local else None, False) == 0
    assert _built(site)[0]["fingerprints"] == {
        label: fingerprint for label, fingerprint in fingerprints.items() if label not in local
    }
