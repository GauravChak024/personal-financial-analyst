"""Printed numbers to paise, dates and units. Uses Decimal, so 4,999.75 stays exact."""

from __future__ import annotations

from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from ai.values import amount


def paise(value: Decimal | int | float | str | None) -> int | None:
    """Rupees → paise, rounded half up. Strings may carry Indian commas and ₹; only a leading or trailing minus makes
    them negative (a Dr/Cr suffix doesn't change the sign)."""
    if value is None or value == "":
        return None
    if isinstance(value, str):
        a = amount(value)
        if a is None:
            return None
        return -a.paise if a.negative else a.paise
    try:
        d = value if isinstance(value, Decimal) else Decimal(str(value))
    except InvalidOperation:
        return None
    return int((d * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def number(value: Decimal | None, places: int = 4) -> float | None:
    """Units and NAVs as JSON numbers, rounded to `places` decimals (statements print 3–4)."""
    if value is None:
        return None
    return float(round(value, places))


DATE_FORMATS = ("%d-%b-%Y", "%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d", "%d %b %Y", "%d-%b-%y", "%d/%m/%y")


def iso_date(value: date | str | None) -> str | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = value.strip()
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    return None
