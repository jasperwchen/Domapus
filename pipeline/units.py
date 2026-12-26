"""Accepted Redfin headers, newest first, and wire precision."""

import difflib
from dataclasses import dataclass, field

# Order defines the wire and the panel schema (`redfin.PANEL_COLUMNS`). Do not reorder.
LEVEL_HEADERS = {
    "homes_sold": ("HOMES SOLD",),
    "median_sale_price": ("MEDIAN SALE PRICE NSA ($)",),
    "median_dom": ("MEDIAN DAYS ON MARKET (DAYS)",),
    "avg_sale_to_list_ratio": ("AVERAGE SALE TO LIST RATIO (%)",),
    "sold_above_list": ("SHARE SOLD ABOVE ORIGINAL LIST (%)",),
    "new_listings": ("NEW LISTINGS",),
    "active_listings": ("ACTIVE LISTINGS",),
    "inventory": ("INVENTORY",),
    "pending_sales": ("PENDING SALES",),
    "median_list_price": ("MEDIAN NEW LISTING PRICE ($)",),
    "median_list_ppsf": ("MEDIAN NEW LISTING PRICE PER SQ.FT. ($)",),
    "median_ppsf": ("MEDIAN SALE PRICE PER SQ.FT. ($)",),
    "months_of_supply": ("MONTHS OF SUPPLY",),
    "off_market_in_two_weeks": ("PERCENT OFF MARKET IN TWO WEEKS (%)",),
}

# DOM and supply headers have changed scale; changes derives the divisor from the levels.
YOY_HEADERS = {
    "homes_sold": ("HOMES SOLD YOY (%)",),
    "median_sale_price": ("MEDIAN SALE PRICE NSA YOY (%)",),
    "median_dom": ("MEDIAN DAYS ON MARKET YOY (DAYS)", "MEDIAN DAYS ON MARKET YOY (%)"),
    "avg_sale_to_list_ratio": ("AVERAGE SALE TO LIST RATIO YOY (PPTS)",),
    "sold_above_list": ("SHARE SOLD ABOVE ORIGINAL LIST YOY (PPTS)",),
    "new_listings": ("NEW LISTINGS YOY (%)",),
    "active_listings": ("ACTIVE LISTINGS YOY (%)",),
    "inventory": ("INVENTORY YOY (%)",),
    "pending_sales": ("PENDING SALES YOY (%)",),
    "median_list_price": ("MEDIAN NEW LISTING PRICE YOY (%)",),
    "median_list_ppsf": ("MEDIAN NEW LISTING PRICE PER SQ.FT. YOY (%)",),
    "median_ppsf": ("MEDIAN SALE PRICE PER SQ.FT. YOY (%)",),
    "months_of_supply": ("MONTHS OF SUPPLY YOY (MONTHS)", "MONTHS OF SUPPLY YOY (%)"),
    "off_market_in_two_weeks": ("PERCENT OFF MARKET IN TWO WEEKS YOY (PPTS)",),
}

assert tuple(LEVEL_HEADERS) == tuple(YOY_HEADERS), \
    "level and YoY tables must declare the same metrics in the same order"

METRICS = tuple(LEVEL_HEADERS)

IDENTIFIERS = [
    "LAST UPDATED", "FREQUENCY", "PERIOD BEGIN", "PERIOD END",
    "REGION ID", "REGION TYPE", "REGION NAME", "METRO",
]

READ_COLUMNS = (
    IDENTIFIERS
    + [h[0] for h in LEVEL_HEADERS.values()]
    + [h[0] for h in YOY_HEADERS.values()]
)

# Integer on the wire. Everything else keeps decimals.
INTEGER_KEYS = {
    "homes_sold", "new_listings", "active_listings", "inventory", "pending_sales",
    "median_dom", "median_sale_price", "median_list_price", "zhvi",
}

# Decimal places for the non-integer columns.
DECIMALS = {
    "median_ppsf": 2, "median_list_ppsf": 2,
    "avg_sale_to_list_ratio": 2, "sold_above_list": 2, "off_market_in_two_weeks": 2,
    "months_of_supply": 2,
    "median_dom_yoy": 2, "months_of_supply_yoy": 2,
}
DEFAULT_DECIMALS = 2


@dataclass(frozen=True, slots=True)
class Binding:
    level: dict
    yoy: dict
    aliased: dict
    missing_yoy: list

    read_columns: list = field(init=False)

    def __post_init__(self):
        columns = IDENTIFIERS + [self.level[k] for k in METRICS] + [
            self.yoy[k] for k in METRICS if self.yoy[k] is not None
        ]
        object.__setattr__(self, "read_columns", columns)

    def report(self) -> dict:
        return {
            "aliased": dict(self.aliased),
            "missing_yoy": list(self.missing_yoy),
            "read_columns": len(self.read_columns),
        }


def _suggest(want: str, header) -> str:
    close = difflib.get_close_matches(want, header, n=3, cutoff=0.6)
    return f" Closest in file: {close}." if close else ""


def resolve(header, error) -> Binding:
    present = set(header)

    missing_ids = [c for c in IDENTIFIERS if c not in present]
    if missing_ids:
        raise error(
            f"redfin_raw: {len(missing_ids)} identifier column(s) missing: {missing_ids}."
            + "".join(_suggest(c, header) for c in missing_ids)
            + f"\nFile has {len(header)} columns: {list(header)}"
        )

    aliased = {}

    def bind(headers, suffix=""):
        bound = {}
        for key, spellings in headers.items():
            found = next((h for h in spellings if h in present), None)
            bound[key] = found
            if found is not None and found != spellings[0]:
                aliased[key + suffix] = found
        return bound

    level = bind(LEVEL_HEADERS)
    unmatched = [(key, LEVEL_HEADERS[key]) for key, value in level.items() if value is None]
    if unmatched:
        lines = [
            f"  {key}: none of {list(spellings)} present." + _suggest(spellings[0], header)
            for key, spellings in unmatched
        ]
        raise error(
            f"redfin_raw: {len(unmatched)} LEVEL column(s) missing (schema drift). The "
            f"levels are the published wire, so this stops the run:\n" + "\n".join(lines)
            + f"\nFile has {len(header)} columns: {list(header)}"
            + "\nIf the column was renamed, add the new spelling FIRST in "
            "units.LEVEL_HEADERS and check whether its scale moved too."
        )

    yoy = bind(YOY_HEADERS, "_yoy")
    missing_yoy = [key for key, value in yoy.items() if value is None]
    return Binding(level, yoy, aliased, missing_yoy)


def has_sales(row: dict) -> bool:
    """Redfin ships rows with every value blank, so look at the values, not the row."""
    return any(row.get(metric) is not None for metric in METRICS)


def coerce(key: str, val):
    # Feed-scale correction belongs to reconciliation, before YoY is overwritten.
    if val is None:
        return None
    if isinstance(val, str):
        v = val.strip()
        if v in ("", "NA"):
            return None
        val = v
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    if f != f:  # NaN
        return None

    if key in INTEGER_KEYS:
        return int(round(f))
    return round(f, DECIMALS.get(key, DEFAULT_DECIMALS))
