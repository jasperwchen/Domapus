"""Column-major snapshot: the frontend loads each column into a typed array for transfer."""

import hashlib
import itertools
import json
import logging
import math
from datetime import date, datetime, timezone
from pathlib import Path

from .contracts import PipelineError, assert_ranges, require
from .units import METRICS, coerce, has_sales

log = logging.getLogger(__name__)

FORMAT = "domapus-snapshot"
VERSION = 3

NULL_SENTINEL = -2147483648

METADATA_KEYS = ["city", "county", "state", "metro", "lat", "lng", "period_end"]
ZHVI_KEYS = ["zhvi", "zhvi_mom", "zhvi_yoy"]

REDFIN_KEYS = [key for metric in METRICS for key in (metric, f"{metric}_yoy")]
SOURCE_KEYS = METADATA_KEYS + ZHVI_KEYS + REDFIN_KEYS

STAT_KEYS = ["msp_rse", "dom_rse", "rel", "f_h12", "f_sigma", "f_tier", "lisa"]

COVERAGE = ("both", "redfin_only", "zhvi_only", "no_data")
# (has Redfin values, has a Zillow value) -> name
COVERAGE_STATE = {(True, True): "both", (True, False): "redfin_only",
                  (False, True): "zhvi_only", (False, False): "no_data"}
COVERAGE_CODE = {"no_data": 0, "zhvi_only": 1, "redfin_only": 2, "both": 3}

DICT_COLUMNS = ("st", "ci", "co", "me")

# Positional wire format, shared with FIELD_OF in zip-table.ts. The suffixes on dom_yoy_d
# and mos_yoy_m denote differences in days and months.
# Each d[j] holds one column for all ZIPs so the browser can transfer it. This removed
# a 173 ms object rebuild and a 238 ms clone.
COLUMNS: list[tuple[str, str, float]] = [
    ("st", "state", 1), ("ci", "city", 1), ("co", "county", 1), ("me", "metro", 1),
    ("lat", "lat", 1e5), ("lng", "lng", 1e5),
    ("bw", "bw", 1e4), ("bs", "bs", 1e4), ("be", "be", 1e4), ("bn", "bn", 1e4),
    ("cov", "cov", 1),

    ("msp", "median_sale_price", 1), ("ppsf", "median_ppsf", 100),
    ("hs", "homes_sold", 1), ("al", "active_listings", 1),
    ("dom", "median_dom", 1), ("abv", "sold_above_list", 100),
    ("mos", "months_of_supply", 100), ("zhvi", "zhvi", 1),

    ("mlp", "median_list_price", 1), ("lppsf", "median_list_ppsf", 100),
    ("ps", "pending_sales", 1), ("nl", "new_listings", 1), ("inv", "inventory", 1),
    ("s2l", "avg_sale_to_list_ratio", 100), ("om2", "off_market_in_two_weeks", 100),

    ("msp_yoy", "median_sale_price_yoy", 100), ("ppsf_yoy", "median_ppsf_yoy", 100),
    ("hs_yoy", "homes_sold_yoy", 100), ("al_yoy", "active_listings_yoy", 100),
    ("dom_yoy_d", "median_dom_yoy", 100), ("abv_yoy", "sold_above_list_yoy", 100),
    ("mos_yoy_m", "months_of_supply_yoy", 100), ("zhvi_yoy", "zhvi_yoy", 100),

    ("mlp_yoy", "median_list_price_yoy", 100), ("lppsf_yoy", "median_list_ppsf_yoy", 100),
    ("ps_yoy", "pending_sales_yoy", 100), ("nl_yoy", "new_listings_yoy", 100),
    ("inv_yoy", "inventory_yoy", 100),
    ("s2l_yoy", "avg_sale_to_list_ratio_yoy", 100),
    ("om2_yoy", "off_market_in_two_weeks_yoy", 100),

    ("zhvi_mom", "zhvi_mom", 100),

    ("msp_rse", "msp_rse", 1e4), ("dom_rse", "dom_rse", 1e4), ("rel", "rel", 1),
    ("f_h12", "f_h12", 1), ("f_sigma", "f_sigma", 1e4), ("f_tier", "f_tier", 1),
    ("lisa", "lisa", 1),
]

SNAPSHOT_COLUMNS = [short for short, _, _ in COLUMNS]
SCALES = {short: scale for short, _, scale in COLUMNS}
SOURCE_OF = {short: src for short, src, _ in COLUMNS}

assert len(SNAPSHOT_COLUMNS) == 49, f"f is {len(SNAPSHOT_COLUMNS)} names, the wire format has 49"
assert len(set(SNAPSHOT_COLUMNS)) == 49, "duplicate short name in SNAPSHOT_COLUMNS"

# Long painted name -> wire name. Only these may carry `breaks`.
PAINTED_SHORT = {
    "zhvi": "zhvi", "median_sale_price": "msp", "median_ppsf": "ppsf",
    "homes_sold": "hs", "active_listings": "al", "median_dom": "dom",
    "sold_above_list": "abv", "months_of_supply": "mos",
}


def assemble(zcta_meta: dict, zhvi: dict, redfin: dict, geometry: dict | None = None,
             ) -> tuple[dict, str | None, dict]:
    """Use polygon inner points when available because a centroid can fall outside a ZCTA."""
    from .geom import offsets

    geometry = geometry or {}
    out: dict[str, dict] = {}
    max_period = None
    coverage = dict.fromkeys(COVERAGE, 0)
    anchored = 0

    for zip_code, meta in zcta_meta.items():
        r = redfin.get(zip_code)
        z = zhvi.get(zip_code)

        state = COVERAGE_STATE[has_sales(r or {}), bool(z)]
        coverage[state] += 1
        raw = {**meta, **(r or {}), **(z or {})}

        record = {}
        for key in SOURCE_KEYS:
            v = raw.get(key)
            if key in ("city", "county", "state", "metro", "period_end"):
                record[key] = v
            elif key in ("lat", "lng"):
                record[key] = None if v is None else round(float(v), 5)
            else:
                record[key] = coerce(key, v)

        g = geometry.get(zip_code)
        if g is not None:
            record["lat"] = round(g["lat"], 5)
            record["lng"] = round(g["lon"], 5)
            anchored += 1
        record["bw"], record["bs"], record["be"], record["bn"] = offsets(
            g, record["lng"], record["lat"]
        )
        record["cov"] = COVERAGE_CODE[state]
        record.update(dict.fromkeys(STAT_KEYS))

        pe = record.get("period_end")
        if pe and (max_period is None or pe > max_period):
            max_period = pe
        out[zip_code] = record

    orphans = sorted(set(redfin) - set(zcta_meta))
    coverage.update(orphans=len(orphans), orphan_zips=orphans, polygon_anchored=anchored)
    log.info(
        "Assembled %s ZIPs; %s carry a real polygon anchor and bbox, %s fall back "
        "to the metadata centroid",
        f"{len(out):,}", f"{anchored:,}", f"{len(out) - anchored:,}",
    )
    return out, max_period, coverage


# `period_end` lags ~35-65 days on a healthy feed, so staleness WARNS at 45 and still
# publishes: refusing to ship stale data also suppresses the banner that explains it.
# 120 days (two missed publications) is a broken feed and fails.
STALE_WARN_DAYS = 45
MAX_PERIOD_AGE_DAYS = 120

# Redfin publishes before ZHVI (16th); a run between the two ships half a release. One
# month apart warns and publishes, two fails.
MAX_PERIOD_GAP_MONTHS = 1


def _month_index(period: str) -> int:
    d = date.fromisoformat(period[:10])
    return d.year * 12 + d.month


def validate(records: dict, redfin_period: str | None, zhvi_period: str | None) -> dict:
    require(bool(records), "Output is empty — no ZIPs assembled")
    # Statistics are filled later, so only check source columns.
    null_columns = [k for k in SOURCE_KEYS if all(r.get(k) is None for r in records.values())]
    require(not null_columns, f"All-null output columns (likely input schema drift): {null_columns}")
    assert_ranges(records, "snapshot")

    ages = {}
    for label, period in (("redfin", redfin_period), ("zhvi", zhvi_period)):
        require(period is not None, f"{label} data has no period — cannot verify freshness")
        try:
            age = (datetime.now(timezone.utc).date() - date.fromisoformat(period[:10])).days
        except ValueError as e:
            raise PipelineError(f"{label} period is not a valid date: {period!r}") from e
        require(age <= MAX_PERIOD_AGE_DAYS,
                f"{label}: newest period {period} is {age} days old (limit "
                f"{MAX_PERIOD_AGE_DAYS}). That is two missed publications; the feed "
                f"has stopped, not merely slipped.")
        if age > STALE_WARN_DAYS:
            log.warning(
                "%s period %s is %d days old — publishing anyway, with the banner",
                label, period, age,
            )
        ages[label] = age

    gap = _month_index(redfin_period) - _month_index(zhvi_period)
    behind, ahead = ("zhvi", "redfin") if gap > 0 else ("redfin", "zhvi")
    require(abs(gap) <= MAX_PERIOD_GAP_MONTHS,
            f"redfin is at {redfin_period} and zhvi at {zhvi_period}, {abs(gap)} "
            f"months apart (limit {MAX_PERIOD_GAP_MONTHS}). {behind} has missed a "
            f"publication that {ahead} made; this is a broken feed, not a late one.")
    if gap:
        log.warning(
            "redfin %s and zhvi %s are a month apart — %s has not published yet. "
            "Publishing anyway; move the cron later if this repeats.",
            redfin_period, zhvi_period, behind,
        )

    log.info("Validation passed: %s ZIPs, %s columns", f"{len(records):,}", len(SNAPSHOT_COLUMNS))
    return {"period_age_days": ages, "period_gap_months": gap,
            "columns": len(SNAPSHOT_COLUMNS), "zips": len(records)}


def read_live(path: Path) -> dict | None:
    """The published snapshot, parsed once per run, or None if unusable."""
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        log.warning("Could not read the live snapshot %s: %s", path, e)
        return None
    if not all(k in payload for k in ("f", "z", "d")):
        log.warning("Live snapshot %s carries no f/z/d — treating it as absent", path)
        return None
    return payload


def _unique_strings(items) -> bool:
    return (isinstance(items, list) and all(isinstance(item, str) for item in items)
            and len(items) == len(set(items)))


def _valid_live_column(values, scale, table, dictionary: bool) -> bool:
    return (
        isinstance(scale, (int, float)) and not isinstance(scale, bool)
        and math.isfinite(scale) and scale > 0
        and all(isinstance(value, (int, float)) and math.isfinite(value) for value in values)
        and (not dictionary or (isinstance(table, list)
                                and all(isinstance(value, int) for value in values)))
    )


def decode_live(payload: dict | None, keys=None) -> tuple[str | None, dict]:
    """Decode native values for the gate. Diff compares exact wire integers instead."""
    if payload is None:
        return None, {}

    ts = payload.get("last_updated_utc") or payload.get("built_utc")
    if payload.get("format") != FORMAT or payload.get("version") != VERSION:
        # An older shape would decode to garbage; give the gate no baseline instead.
        log.warning("Live snapshot is %s v%s, not %s v%s — no baseline for the gate",
                    payload.get("format"), payload.get("version"), FORMAT, VERSION)
        return ts, {}

    fields, zips, data = (payload.get(k) for k in ("f", "z", "d"))
    sentinel = payload.get("null_sentinel", NULL_SENTINEL)
    scales = payload.get("scales", {})
    dicts = payload.get("dicts", {})

    required = set(keys) if keys is not None else set(SOURCE_OF.values())
    valid = (
        _unique_strings(fields) and _unique_strings(zips)
        and isinstance(data, list) and len(data) == len(fields)
        and all(isinstance(col, list) and len(col) == len(zips) for col in data)
        and isinstance(scales, dict) and isinstance(dicts, dict)
        and required <= {SOURCE_OF.get(f, f) for f in fields}
        and all(_valid_live_column(col, scales.get(short), dicts.get(short), short in dicts)
                for short, col in zip(fields, data))
    )
    if not valid:
        log.warning("Live snapshot has invalid columns, lengths or scales; no baseline for the gate")
        return ts, {}

    out: dict[str, dict] = {z: {} for z in zips}
    for short, col in zip(fields, data):
        key = SOURCE_OF.get(short, short)
        if keys is not None and key not in keys:
            continue
        if short in dicts:
            table = dicts[short]
            values = (_dict_at(value, table) for value in col)
        elif scales[short] == 1:
            values = (None if value == sentinel else value for value in col)
        else:
            scale = scales[short]
            values = (None if value == sentinel else value / scale for value in col)
        for z, value in zip(zips, values):
            out[z][key] = value
    return ts, out


# --- The change report ---------------------------------------------------------------
# Both sides go through `encode_columns`, so quantisation cannot read as movement. Status
# distinguishes no baseline and a format change from a real count; the publish decision
# reads the release digest, not this.
DIFF_COMPARED = "compared"
DIFF_NO_BASELINE = "no_baseline"
DIFF_FORMAT_CHANGE = "format_change"


def _dict_at(code: int, table: list):
    """One dictionary-coded cell to its string. Codes index a PER-RELEASE table."""
    return table[code] if 0 <= code < len(table) else None


def diff(live: dict | None, records: dict, encoded=None) -> dict:
    """Compare wire values after S5c fills all seven statistics columns."""
    require(not records or any(r.get("rel") is not None for r in records.values()),
            "changes: every record has a null `rel`, so the statistics stages have "
            "not run yet. Diffing here would report seven columns as moved for "
            "every ZIP. Call diff() after S5c, next to the snapshot write.")

    zips, dicts, columns = encoded or encode_columns(records)
    uncounted = {
        "zips": {"total": len(zips), "added": 0, "removed": 0, "changed": len(zips)},
        "data_points": None,
        "by_column": {},
    }

    if live is None:
        return {
            "status": DIFF_NO_BASELINE,
            **uncounted,
            "zips": {**uncounted["zips"], "added": len(zips)},
            "note": "no readable live snapshot to compare against",
        }

    if live.get("f") != SNAPSHOT_COLUMNS or live.get("version") != VERSION:
        return {
            "status": DIFF_FORMAT_CHANGE,
            **uncounted,
            "live_version": live.get("version"),
            "live_columns": len(live.get("f") or []),
            "note": "the wire format changed; every ZIP reads as changed for a "
                    "structural reason, so a movement count would be a lie",
        }

    live_at = {z: i for i, z in enumerate(live["z"])}
    pairs = [(i, live_at[z]) for i, z in enumerate(zips) if z in live_at]
    live_dicts = live.get("dicts", {})

    moved = bytearray(len(zips))
    by_column: dict[str, int] = {}
    for j, short in enumerate(SNAPSHOT_COLUMNS):
        new_col, old_col = columns[j], live["d"][j]
        if short in DICT_COLUMNS:
            new_table, old_table = dicts[short], live_dicts.get(short, [])
            compared = ((i, _dict_at(new_col[i], new_table), _dict_at(old_col[k], old_table))
                        for i, k in pairs)
        else:
            compared = ((i, new_col[i], old_col[k]) for i, k in pairs)
        count = 0
        for i, new, old in compared:
            if new != old:
                moved[i] = 1
                count += 1
        if count:
            by_column[short] = count

    added = len(zips) - len(pairs)
    removed = len(live["z"]) - len(pairs)
    return {
        "status": DIFF_COMPARED,
        "zips": {"total": len(zips), "added": added, "removed": removed,
                 "changed": sum(moved) + added + removed},
        "data_points": sum(by_column.values()),
        # One column moving for every ZIP is a renamed column or lost scale, not a market.
        "by_column": dict(sorted(by_column.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def _encode(value, scale: float) -> int:
    """One cell to int32. `None` becomes the declared sentinel, never 0."""
    if value is None:
        return NULL_SENTINEL
    v = int(round(float(value) * scale)) if scale != 1 else int(round(float(value)))
    if not -2147483647 <= v <= 2147483647:
        raise PipelineError(
            f"snapshot: {value!r} at scale {scale} encodes to {v}, which does not "
            f"fit int32 (or collides with the null sentinel)."
        )
    return v


def encode_columns(records: dict) -> tuple[list[str], dict[str, list[str]], list[list[int]]]:
    """(zips, dicts, columns): exactly the ints `write_snapshot` ships."""
    zips = sorted(records)
    rows = [records[z] for z in zips]
    dicts: dict[str, list[str]] = {}
    columns: list[list[int]] = []
    for short, key, scale in COLUMNS:
        if short in DICT_COLUMNS:
            dicts[short] = sorted({row[key] for row in rows if row.get(key)})
            codes = {value: i for i, value in enumerate(dicts[short])}
            columns.append([codes.get(row.get(key), NULL_SENTINEL) for row in rows])
        else:
            columns.append([_encode(row.get(key), scale) for row in rows])

    # Decoded bbox span check: the 1e4 scale was once applied twice.
    from .geom import assert_bbox_scale

    by_name = dict(zip(SNAPSHOT_COLUMNS, columns))
    assert_bbox_scale(by_name, SCALES["bw"], NULL_SENTINEL)

    return zips, dicts, columns


# Snapshot content identity; release.py combines it with history, paint, and metadata.
DIGEST_KEYS = (
    "version", "null_sentinel", "f", "z", "d", "dicts", "scales",
    "classes", "breaks", "classing",
    "period_start", "period_end", "frequency", "vintage", "zhvi_month",
)


def payload_digest(payload: dict) -> str:
    """sha256 over the snapshot's content keys, canonically serialised."""
    blob = json.dumps({k: payload[k] for k in DIGEST_KEYS if k in payload},
                      sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def write_snapshot(records: dict, out_path: Path, envelope: dict, encoded=None) -> dict:
    """Write the column-major envelope. `encoded` reuses an `encode_columns` result."""
    zips, dicts, columns = encoded or encode_columns(records)

    payload = {
        "format": FORMAT,
        "version": VERSION,
        "null_sentinel": NULL_SENTINEL,
        **envelope,
        "dicts": dicts,
        "scales": SCALES,
        "f": SNAPSHOT_COLUMNS,
        "z": zips,
        "d": columns,
    }

    _assert_encoder_contracts(payload, zips)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    # allow_nan=False refuses the only value JSON would not round-trip, so the file equals
    # the payload and the 11 MB re-parse is unnecessary.
    out_path.write_text(json.dumps(payload, separators=(",", ":"), allow_nan=False),
                        encoding="utf-8")
    _assert_payload_matches_records(payload, records)

    return {"zips": len(zips), "columns": len(SNAPSHOT_COLUMNS),
            "bytes": out_path.stat().st_size,
            "payload_digest": payload_digest(payload)}


def _assert_encoder_contracts(payload: dict, zips: list[str]) -> None:
    f, d = payload["f"], payload["d"]
    require(f == SNAPSHOT_COLUMNS, "snapshot: f does not match SNAPSHOT_COLUMNS")
    require(len(f) == 49, f"snapshot: f has {len(f)} names, expected 49")
    require(len(d) == len(f), f"snapshot: {len(d)} columns for {len(f)} names")
    bad = [short for short, col in zip(f, d) if len(col) != len(zips)]
    require(not bad, f"snapshot: column(s) {bad} are not len(z) = {len(zips):,}")
    missing = [short for short in f if short not in payload["scales"]]
    require(not missing, f"snapshot: no scale declared for {missing}")
    require(all(len(z) == 5 and z.isdigit() for z in zips),
            "snapshot: z contains a ZIP that is not 5 digits — leading zeros lost")
    require(zips == sorted(set(zips)), "snapshot: z is not sorted and unique")

    for short, table in payload["dicts"].items():
        j = f.index(short)
        over = [c for c in d[j] if c != NULL_SENTINEL and not 0 <= c < len(table)]
        require(not over,
                f"snapshot: {short} has {len(over)} code(s) outside its dictionary of {len(table)}")

    breaks = payload.get("breaks", {})
    classes = payload.get("classes")
    for short, edges in breaks.items():
        require(short in f, f"snapshot: breaks names {short!r}, which is not a column")
        require(len(edges) == classes - 1,
                f"snapshot: breaks[{short}] has {len(edges)} edges, expected {classes - 1}")
    unpainted = set(breaks) - set(PAINTED_SHORT.values())
    require(not unpainted,
            f"snapshot: breaks carries unpainted column(s) {sorted(unpainted)} — a "
            "legend that does not exist")

    # Upstream clamps s2l to [50, 200]; abv reaches 100.04.
    for short, lo, hi in (("s2l", 50.0, 200.0), ("abv", 0.0, 101.0)):
        j, scale = f.index(short), payload["scales"][short]
        off = [v for v in d[j] if v != NULL_SENTINEL and not lo <= v / scale <= hi]
        require(not off, f"snapshot: {short} has {len(off)} value(s) outside [{lo}, {hi}]: "
                         f"{[v / scale for v in off[:3]]}")


def _assert_payload_matches_records(payload: dict, records: dict, sample: int = 200) -> None:
    f, z, d = payload["f"], payload["z"], payload["d"]
    sentinel = payload["null_sentinel"]
    scales, dicts = payload["scales"], payload["dicts"]
    row_of = {zip_code: i for i, zip_code in enumerate(z)}

    # Include real zeros and nulls so the sentinel cannot collapse them unnoticed.
    zeros, nulls, probe = [], [], None
    for short in f:
        if short in dicts:
            continue
        key = SOURCE_OF[short]
        z0 = list(itertools.islice((zc for zc in z if records[zc].get(key) == 0), 20))
        zn = list(itertools.islice((zc for zc in z if records[zc].get(key) is None), 20))
        if z0 and zn:
            probe, zeros, nulls = short, z0, zn
            break
    if probe is None:
        # `cov` alone has both over a real release; only tiny fixtures lack one.
        if len(z) >= 1000:
            raise PipelineError(
                "snapshot round-trip: no column carries both a real 0 and a null "
                "across {:,} ZIPs, so the null-vs-zero distinction is untestable. "
                "The encoder is probably collapsing them.".format(len(z))
            )
        log.warning(
            "round-trip: only %d ZIPs and no column with both a real 0 and a null; "
            "the null/zero distinction is untested on this input", len(z),
        )

    picks = list(dict.fromkeys(zeros + nulls + z[:: max(1, len(z) // sample)]))
    for zip_code in picks:
        i = row_of[zip_code]
        rec = records[zip_code]
        for j, short in enumerate(f):
            raw = d[j][i]
            want = rec.get(SOURCE_OF[short])
            prefix = f"snapshot round-trip: {zip_code} {short}"
            if short in dicts:
                got = dicts[short][raw] if raw != sentinel else None
                require(want == got, f"{prefix}: {want!r} != {got!r}")
            elif want is None:
                require(raw == sentinel,
                        f"{prefix} is null in memory but encoded as {raw}, not the sentinel")
            else:
                require(raw != sentinel,
                        f"{prefix} is {want!r} in memory but encoded as the null sentinel")
                scale = scales[short]
                expected = _encode(want, scale)
                require(raw == expected,
                        f"{prefix}: {want!r} at scale {scale} should encode to {expected}, file has {raw}")

    log.info(
        "Round-trip: %s ZIPs x %d columns, null/zero probed on %r",
        f"{len(picks):,}", len(f), probe,
    )
