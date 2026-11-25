"""Recognises what a cell holds: a date, an amount or text."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime

# The contract's date formats, in its order (LayoutProfile.date_format).
DATE_FORMATS = ["%d/%m/%y", "%d/%m/%Y", "%d %b %Y", "%d-%m-%Y %H:%M:%S", "%d-%m-%Y", "%Y-%m-%d", "%Y-%m-%d %H:%M:%S",
                "%d-%b-%Y", "%d-%b-%y", "%d %b %y"]  # month names: 01-Apr-2025 (common on Indian bank exports)

# Broader than DATE_FORMATS on purpose: header guessing only needs "looks like a date", in any common shape.
_DATE_LIKE = re.compile(
    r"^(\d{1,2}[/\-. ](\d{1,2}|[A-Za-z]{3,9})[/\-. ,]{1,2}\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Za-z]{3,9} \d{1,2},? \d{4})"
    r"([ T]\d{1,2}:\d{2}(:\d{2})?( ?[AaPp][Mm])?)?$")

_CURRENCY = re.compile(r"^(₹|rs\.?|inr)\s*", re.IGNORECASE)
_SUFFIX = re.compile(r"\s*\(?(dr|cr)\.?\)?$", re.IGNORECASE)
_NUMBER = re.compile(r"^(?P<sign>[+-])?(?P<int>\d{1,3}(?:,\d{2,3})+|\d+)(?P<frac>\.\d+)?(?P<trail>-)?$")


def date_formats(value: str | None) -> list[str]:
    """The date formats that parse this value exactly."""
    if not value:
        return []
    out = []
    for fmt in DATE_FORMATS:
        try:
            datetime.strptime(value, fmt)
            out.append(fmt)
        except ValueError:
            pass
    return out


def is_date_like(value: str | None) -> bool:
    return bool(value) and (bool(_DATE_LIKE.match(value)) or bool(date_formats(value)))  # type: ignore[arg-type]


@dataclass(frozen=True)
class Amount:
    suffix: str | None  # "dr" | "cr" | None
    negative: bool
    has_commas: bool
    indian_grouping: bool  # grouping that only Indian style produces (e.g. 1,12,400)
    int_digits: int
    has_fraction: bool
    paise: int  # absolute value in paise (fractions beyond 2 places truncated)


def amount(value: str | None) -> Amount | None:
    """Parse an amount's shape, or None if the cell is not an amount. "2800.00 Dr", "1,12,400.00", "-25000.75",
    "(₹ 1,386.00)" is not supported (rare in Indian exports)."""
    if not value:
        return None
    s = _CURRENCY.sub("", unspace(value.strip()))
    suffix = None
    m = _SUFFIX.search(s)
    if m and m.start() > 0:
        suffix = m.group(1).lower()
        s = s[: m.start()]
    s = _CURRENCY.sub("", s.strip())
    n = _NUMBER.match(s)
    if not n:
        return None
    integer = n.group("int")
    frac = (n.group("frac") or ".")[1:]
    paise = int(integer.replace(",", "")) * 100 + int((frac + "00")[:2])
    return Amount(suffix=suffix, negative=bool(n.group("sign") == "-" or n.group("trail")),
                  has_commas="," in integer, indian_grouping=_is_only_indian(integer),
                  int_digits=len(integer.replace(",", "")), has_fraction=n.group("frac") is not None, paise=paise)


def unspace(text: str) -> str:
    """"1 2 8 Dr." → "128 Dr.": join a letter-spaced number from a PDF, only when every piece is one character, so two
    numbers in one cell ("100 200") are never glued together. Same rule as Node's parseMoney."""
    m = re.match(r"^(.*?)(\s*\(?(?:dr|cr)\.?\)?)?$", text, re.IGNORECASE)
    if not m:
        return text
    pieces = m.group(1).split()
    if len(pieces) > 1 and all(re.fullmatch(r"[\d.,]", p) for p in pieces):
        return "".join(pieces) + (m.group(2) or "")
    return text


def _is_only_indian(integer: str) -> bool:
    # "12,400" and "1,386" are valid in both styles; only a 2-digit group before the last 3 is Indian-only.
    groups = integer.split(",")
    return len(groups) >= 3 and all(len(g) == 2 for g in groups[1:-1])


def is_number_like(value: str | None) -> bool:
    return amount(value) is not None
