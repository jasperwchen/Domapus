import pytest

from conftest import ROOT, price_records as _snapshot, read_json

from pipeline import gate
from pipeline.contracts import PipelineError

BASELINE = ROOT / "tests" / "baselines" / "diff_gate.json"


@pytest.fixture(scope="module")
def thresholds():
    return gate.load_thresholds(BASELINE)


# The gate exists because 26,267 of 33,771 ZIPs (77.8%) changed in one month and nothing stopped it.
def test_baseline_calibration(thresholds):
    payload = read_json(BASELINE)
    assert payload["generated_from"]["panel_periods"] == 173
    assert payload["generated_from"]["panel_transitions"] == 172
    assert "archive" in payload["note"]
    msp = payload["thresholds"]["median_sale_price"]
    assert 0.10 < msp["observed_median"] < 0.20
    assert thresholds["median_sale_price"]["moved_gt_25pct"] > msp["observed_max"]
    assert payload["thresholds"]["zhvi"]["observed_p99"] == 0.0
    assert thresholds["zhvi"]["moved_gt_25pct"] == 0.01


@pytest.mark.parametrize("price,sold,error", [
    (404_000, 20, None),
    (4_000, 20, "Diff gate FAILED"),
    (460_000, 20, "national median moved"),
    (400_000, 40, "homes_sold: national total"),
])
def test_gate_national_shifts(thresholds, price, sold, error):
    live = _snapshot(5000, 400_000, sold=20)
    new = _snapshot(5000, price, sold=sold)
    if price == 460_000:
        assert gate.moved_fraction(new, live, "median_sale_price")[0] == 0.0
    if error:
        with pytest.raises(PipelineError, match=error):
            gate.gate(new, live, thresholds)
    else:
        assert gate.gate(new, live, thresholds)["failures"] == []


def test_a_property_type_swap_is_rejected(thresholds):
    live = _snapshot(5000, 400_000)
    new = _snapshot(5000, 400_000)
    for i, z in enumerate(sorted(new)):
        if i % 5 < 2:
            new[z].update(median_sale_price=1_100_000, median_list_price=1_100_000, median_ppsf=560.0)
    with pytest.raises(PipelineError, match="Diff gate FAILED"):
        gate.gate(new, live, thresholds)


def test_coverage_shift_is_caught(thresholds):
    live = _snapshot(100, 400_000)
    new = _snapshot(100, 400_000)
    with pytest.raises(PipelineError, match=r"coverage\.both"):
        gate.gate(new, live, thresholds,
                  coverage={"both": 20_000, "redfin_only": 3_000,
                            "zhvi_only": 600, "no_data": 4_000},
                  live_coverage={"both": 25_604, "redfin_only": 3_315,
                                 "zhvi_only": 658, "no_data": 4_194})


def test_a_small_bucket_moving_a_few_zips_passes(thresholds):
    live = _snapshot(100, 400_000)
    new = _snapshot(100, 400_000)
    cov = {"both": 25_604, "redfin_only": 3_315, "zhvi_only": 646, "no_data": 4_194}
    gate.gate(new, live, thresholds, coverage={**cov, "zhvi_only": 627}, live_coverage=cov)


def test_a_state_redfin_drops_or_brings_back_does_not_block_the_rest(thresholds):
    full = _snapshot(6000, 400_000)
    for i, row in enumerate(full.values()):
        row["state"] = "LA" if i < 400 else "TX"
    gone = {z: {"state": r["state"], "zhvi": r["zhvi"]} if r["state"] == "LA" else r
            for z, r in full.items()}
    # Zillow does not cover PR, so a blank PR is not news.
    gone["00901"] = {"state": "PR"}

    assert gate.states_without_sales(full) == []
    assert gate.states_without_sales(gone) == ["LA"]
    for new, live in ((gone, full), (full, gone)):
        skip = {"LA"}
        report = gate.gate(new, live, thresholds, coverage=gate.coverage(new, skip),
                           live_coverage=gate.coverage(live, skip))
        assert report["failures"] == []
        with pytest.raises(PipelineError, match=r"coverage\.zhvi_only|coverage\.both"):
            gate.gate(new, live, thresholds, coverage=gate.coverage(new, set()),
                      live_coverage=gate.coverage(live, set()))


def test_override_requires_a_written_reason(thresholds):
    live = _snapshot(5000, 400_000)
    new = _snapshot(5000, 4_000)
    with pytest.raises(PipelineError, match="requires a non-empty override_reason"):
        gate.gate(new, live, thresholds, override=True, reason="   ")

    report = gate.gate(new, live, thresholds, override=True,
                       reason="first run after the 2026-09 feed migration")
    assert report["overridden"] is True
    assert report["reason"]
    assert report["failures"]


def test_no_live_snapshot_skips_rather_than_failing(thresholds):
    report = gate.gate(_snapshot(10, 400_000), {}, thresholds)
    assert report["skipped"]


def test_unreadable_live_snapshot_fails_closed(thresholds):
    with pytest.raises(PipelineError, match="could not be decoded"):
        gate.gate(_snapshot(10, 400_000), {}, thresholds, live_expected=True)

    report = gate.gate(
        _snapshot(10, 400_000), {}, thresholds,
        live_expected=True, override=True,
        reason="rebuilding after a format bump with no readable baseline",
    )
    assert report["overridden"] is True
    assert report["skipped"] == "unreadable live snapshot"
