"""Which column of a broker report means what, and whether that fits the rows."""

from __future__ import annotations

import re
from pydantic import BaseModel

from ai.extract.cells import Row
from ai.invest.money import iso_date, paise

ROLES = ["name_column", "isin_column", "buy_date_column", "sell_date_column", "quantity_column",
         "buy_value_column", "sell_value_column", "buy_price_column", "sell_price_column", "gain_column",
         "fmv_column"]
ISIN = re.compile(r"^IN[EF][0-9A-Z]{9}$")
SHARE = 0.9
GAIN_TOLERANCE_PAISE = 100  # ₹1: brokers round each value to the paisa; a gain off by more is a wrong column


class PnlProfile(BaseModel):
    version: int = 1
    header: list[str]  # the header row it was inferred from (Node can reuse a profile when the header matches)
    name_column: str
    isin_column: str | None
    buy_date_column: str
    sell_date_column: str
    quantity_column: str
    buy_value_column: str | None
    sell_value_column: str | None
    buy_price_column: str | None
    sell_price_column: str | None
    gain_column: str | None
    fmv_column: str | None  # fair market value on 31 Jan 2018 (grandfathering), total for the lot


class ProfileError(Exception):
    """The profile contradicts the rows; the message says how."""


def cell(header: list[str], row: Row, name: str | None) -> str | None:
    """The row's value in the column called `name` (None if there is no such column or the row is shorter)."""
    if name is None or name not in header:
        return None
    j = header.index(name)
    return row[j] if j < len(row) else None


def check(p: PnlProfile, header: list[str], rows: list[Row]) -> None:
    named = {r: getattr(p, r) for r in ROLES if getattr(p, r) is not None}
    for role, name in named.items():
        if name not in header:
            raise ProfileError(f'{role} "{name}" is not a column of the header row')
    if len(set(named.values())) != len(named):
        raise ProfileError("the same column is used for two different meanings")
    if not (p.buy_value_column or p.buy_price_column) or not (p.sell_value_column or p.sell_price_column):
        raise ProfileError("need buy_value_column or buy_price_column, and sell_value_column or sell_price_column")
    if not rows:
        raise ProfileError("no lot rows")

    pairs = [(iso_date(cell(header, r, p.buy_date_column)), iso_date(cell(header, r, p.sell_date_column)))
             for r in rows]
    parsed = [(b, s) for b, s in pairs if b and s]
    if len(parsed) < SHARE * len(rows):
        raise ProfileError(f'"{p.buy_date_column}" / "{p.sell_date_column}" values are not dates on most rows')
    if all(s < b for b, s in parsed):
        raise ProfileError("every sell date is before its buy date: buy and sell date columns are swapped")
    if any(s < b for b, s in parsed):
        raise ProfileError(f'some "{p.sell_date_column}" dates are before their "{p.buy_date_column}" date')
    for r in rows:
        q = quantity(cell(header, r, p.quantity_column))
        if q is None or q <= 0:
            raise ProfileError(f'"{p.quantity_column}" is not a positive quantity on every row')
    if p.isin_column:
        isins = [cell(header, r, p.isin_column) or "" for r in rows]
        if sum(1 for x in isins if ISIN.match(x.strip())) < SHARE * len(rows):
            raise ProfileError(f'"{p.isin_column}" values are not ISINs (like INE009A01021)')
    if p.gain_column:
        bad = 0
        for r in rows:
            buy, sell, gain = amounts(p, header, r)
            if None in (buy, sell, gain) or abs((sell or 0) - (buy or 0) - (gain or 0)) > GAIN_TOLERANCE_PAISE:
                bad += 1
        if bad > (1 - SHARE) * len(rows):
            raise ProfileError(f'"{p.gain_column}" is not sell minus buy on {bad} of {len(rows)} rows: check which '
                               "columns are the buy value, sell value and gain")


def quantity(text: str | None) -> float | None:
    if not text:
        return None
    try:
        return float(text.replace(",", ""))
    except ValueError:
        return None


def amounts(p: PnlProfile, header: list[str], row: Row) -> tuple[int | None, int | None, int | None]:
    """(cost, proceeds, printed gain) in paise for one lot row: values, or price × quantity."""
    def value(name: str | None) -> int | None:
        return paise(cell(header, row, name)) if name else None

    q = quantity(cell(header, row, p.quantity_column))
    buy, sell = value(p.buy_value_column), value(p.sell_value_column)
    if buy is None and q is not None and (price := value(p.buy_price_column)) is not None:
        buy = round(price * q)
    if sell is None and q is not None and (price := value(p.sell_price_column)) is not None:
        sell = round(price * q)
    return buy, sell, value(p.gain_column)
