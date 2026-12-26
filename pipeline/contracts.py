import re
from calendar import monthrange
from datetime import date

import pyarrow as pa
import pyarrow.compute as pc

from .errors import PipelineError as PipelineError


def require(condition: bool, message: str) -> None:
    if not condition:
        raise PipelineError(message)


def assert_monthly_axis(periods: list[str], name: str) -> None:
    """Positional lags are safe only on consecutive calendar month ends."""
    previous = None
    for value in periods:
        current = date.fromisoformat(value)
        ordinal = current.year * 12 + current.month
        if (current.day != monthrange(current.year, current.month)[1]
                or (previous is not None and ordinal != previous + 1)):
            raise PipelineError(f"{name}: expected consecutive month ends near {value}")
        previous = ordinal


# A property-type or seasonal breakout adds rows under the same panel key.
GRAINS = {"panel": ["zip", "period_end"]}
CONSTANTS = {"FREQUENCY": {"Rolling 3 Months"}, "REGION TYPE": {"Zip"}}
OPTIONAL_CONSTANTS = {"IS SEASONALLY ADJUSTED": {"false"}}
CONSTANTS_ABSENT = ["PROPERTY TYPE"]

ZIP_RE = re.compile(r"^\d{5}$")

# Inclusive bounds on non-null snapshot values; percentages use 101.34, not 1.0134.
# Redfin also uses the four price bounds to quarantine sparse outliers at ingest.
RANGES = {
    # Nominal transfers below $1,000 are not usable market-price observations.
    "median_sale_price": (1e3, 1e8),
    # The feed uses 999,999,999 as a listing price sentinel. None in the latest period.
    "median_list_price": (1e3, 1e9),
    "median_ppsf": (1.0, 1e6),
    "median_list_ppsf": (1.0, 1e9),
    # The feed itself clamps the sale-to-list ratio.
    "avg_sale_to_list_ratio": (50.0, 200.0),
    "sold_above_list": (0.0, 101.0),
    "off_market_in_two_weeks": (0.0, 101.0),
    "homes_sold": (0, 1e5),
    "active_listings": (0, 1e6),
    "new_listings": (0, 1e6),
    "pending_sales": (0, 1e6),
    "inventory": (0, 1e6),
    "median_dom": (0, 2e4),
    "months_of_supply": (0, 1e4),
    # Bound recomputed changes in days/months to catch accidental publication of x100 feed values.
    "median_dom_yoy": (-2e4, 2e4),
    "months_of_supply_yoy": (-1e4, 1e4),
}

# Levels above these are shown but never used. ZIPs with three or more sales stayed under
# them in November 2026, at most $4,409 per square foot, 632 days and 82 months.
ODD_ABOVE = {
    "median_sale_price": 5e7,
    "median_list_price": 5e7,
    "median_ppsf": 5e3,
    "median_list_ppsf": 5e3,
    "median_dom": 3 * 365,
    "months_of_supply": 100,
}


def assert_unique_key(tbl: pa.Table, keys, name: str, sample: int = 5) -> None:
    """Run before any reduction: an unproven key made `drop_duplicates` pick arbitrary rows."""
    g = tbl.select(list(keys)).group_by(list(keys)).aggregate([([], "count_all")])
    dup = g.filter(pc.greater(g["count_all"], 1))
    if dup.num_rows:
        raise PipelineError(
            f"{name}: declared key {keys} is NOT unique — {dup.num_rows:,} colliding "
            f"keys across {tbl.num_rows:,} rows.\n"
            f"Sample: {dup.slice(0, sample).to_pylist()}\n"
            f"A reduction on this key would select an ARBITRARY row. Add the missing "
            f"key column(s), or write down an explicit tie-break rule."
        )


def assert_constants(tbl: pa.Table, name: str) -> None:
    optional = {c: a for c, a in OPTIONAL_CONSTANTS.items() if c in tbl.column_names}
    for col, allowed in (CONSTANTS | optional).items():
        require(col in tbl.column_names, f"{name}: constant column {col!r} is missing — schema drift")
        seen = set(pc.unique(tbl[col]).to_pylist())
        unexpected = seen - allowed
        if unexpected:
            raise PipelineError(
                f"{name}: {col!r} holds unexpected value(s) {sorted(unexpected)!r}; "
                f"expected only {sorted(allowed)!r}. The file's semantics have changed."
            )


def assert_columns_absent(header, name: str) -> None:
    present = [c for c in CONSTANTS_ABSENT if c in header]
    require(not present,
            f"{name}: column(s) {present} have REAPPEARED. This file used to be the "
            f"all-residential aggregate with one row per (period, ZIP). A breakout "
            f"dimension means the declared key is no longer unique and every reduction "
            f"in this pipeline would silently pick an arbitrary row. Stop and check the "
            f"feed's row grain before changing the key.")


def assert_zip_format(zips, name: str, sample: int = 5) -> None:
    bad = [z for z in zips if z is None or not ZIP_RE.match(str(z))]
    if bad:
        raise PipelineError(
            f"{name}: {len(bad):,} of {len(zips):,} ZIP values are not 5 digits. Sample: {bad[:sample]!r}"
        )


def assert_ranges(records: dict, name: str, sample: int = 3) -> None:
    failures = []
    for col, (lo, hi) in RANGES.items():
        offenders = [
            (z, r[col]) for z, r in records.items()
            if r.get(col) is not None and not (lo <= r[col] <= hi)
        ]
        if offenders:
            failures.append(
                f"  {col}: {len(offenders):,} value(s) outside [{lo}, {hi}] — "
                f"sample {offenders[:sample]!r}"
            )
    require(not failures, f"{name}: range contract violated. A units change upstream looks exactly "
                          f"like this.\n" + "\n".join(failures))
