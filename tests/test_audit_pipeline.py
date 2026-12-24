import hashlib

import pytest

from conftest import Response

from pipeline import changes, gate, serialize, sources
from pipeline import __main__ as driver
from pipeline.contracts import PipelineError


def prices():
    return {"10001": {m: 100.0 for m in gate.GATED}}


@pytest.mark.parametrize("value", [None, 0, float("nan"), float("inf")])
def test_gate_refuses_unusable_price_comparisons(value):
    live = prices()
    live["10001"]["median_sale_price"] = value
    with pytest.raises(PipelineError, match="median_sale_price.*no usable"):
        gate.gate(prices(), live, {})
    report = gate.gate(prices(), live, {}, override=True, reason="verified rebuild")
    assert report["overridden"]


def test_gate_refuses_missing_metric_and_disjoint_zips():
    live = prices()
    del live["10001"]["median_sale_price"]
    with pytest.raises(PipelineError, match="no usable"):
        gate.gate(prices(), live, {})
    with pytest.raises(PipelineError, match="no usable"):
        gate.gate(prices(), {"10002": prices()["10001"]}, {})


@pytest.mark.parametrize("damage", [
    {"f": ["zhvi"]}, {"d": [[]]}, {"d": []}, {"scales": {}},
    *({"scales": {"msp": value}} for value in (0, -1, float("nan"))),
])
def test_invalid_snapshot_cannot_supply_a_gate_baseline(damage):
    payload = {"format": serialize.FORMAT, "version": serialize.VERSION,
               "f": ["msp"], "z": ["10001"], "d": [[100]], "scales": {"msp": 1}, **damage}
    _, live = serialize.decode_live(payload, keys={"median_sale_price"})
    assert live == {}
    with pytest.raises(PipelineError, match="could not be decoded"):
        gate.gate(prices(), live, {}, live_expected=True)
    assert gate.gate(prices(), live, {}, live_expected=True, override=True,
                     reason="verified rebuild")["overridden"]


@pytest.fixture(params=[False, True], ids=["body", "stream"])
def acquire(request, tmp_path):
    def call(probe):
        if request.param:
            path = tmp_path / "feed.csv"
            sources.download(sources.ZHVI_URL, path, "feed", expected_probe=probe)
            return path.read_bytes()
        return sources.fetch_bytes(sources.ZHVI_URL, "feed", expected_probe=probe)
    return call


@pytest.mark.parametrize("change", ["etag", "body", "length", "missing_etag", None])
def test_acquisition_checks_probe_identity(monkeypatch, acquire, change):
    body = b"a" * 1200
    probe = {"etag": "multipart-2", "content_length": len(body),
             "probe_sha256": hashlib.sha256(body).hexdigest()}
    response = Response(b"b" * 1200 if change == "body" else body,
                        '"new-2"' if change == "etag" else '"multipart-2"')
    if change == "length":
        probe["content_length"] += 1
    if change == "missing_etag":
        response.headers.pop("ETag")
    monkeypatch.setattr(sources.requests, "get", lambda *a, **k: response)
    if change is None:
        assert acquire(probe) == body
    else:
        with pytest.raises(PipelineError, match="identity|probe|bytes"):
            acquire(probe)


@pytest.mark.parametrize("redfin,zhvi", [(None, None), ("local.csv", None), (None, "local.csv")])
def test_skip_probe_requires_both_local_inputs(monkeypatch, tmp_path, redfin, zhvi):
    monkeypatch.setattr(driver, "BUILD", tmp_path)
    with pytest.raises(PipelineError, match="skip-probe.*local"):
        driver.run(redfin, zhvi, skip_probe=True)


@pytest.mark.parametrize("published", [None, 0.0])
def test_undetermined_scale_warns_with_comparison_count(monkeypatch, caplog, published):
    now = {"10001": {"median_sale_price": 100000, "median_sale_price_yoy": 0,
                     "median_dom": 10, "median_dom_yoy": published}}
    before = {"10001": {"median_sale_price": 100000, "median_dom": 10}}
    monkeypatch.setattr(changes, "_period_map", lambda path, period, cols: now if period == "12" else before)
    report = changes._reconcile(None, [str(i) for i in range(14)], 13)
    result = report["metrics"]["median_dom"]
    assert result["status"] == "undetermined"
    assert result["compared"] == (0 if published is None else 1)
    assert "median_dom" in caplog.text and "undetermined" in caplog.text
    assert result["skipped"] in caplog.text


def test_short_history_records_each_missing_scale_check(caplog):
    report = changes._reconcile(None, [str(i) for i in range(13)], 12)
    for metric in ("median_dom", "months_of_supply"):
        assert report["metrics"][metric]["status"] == "undetermined"
        assert report["metrics"][metric]["compared"] == 0
        assert metric in caplog.text
