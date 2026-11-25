"""One set of rules for turning cell values into text, so the same layout looks the same from any file type."""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal

Cell = str | None
Row = list[Cell]


EMPTY_PLACEHOLDERS = {"-", "--", "–", "—"}  # how many Indian statements print an empty Debit/Credit cell


def text(value: str | None) -> Cell:
    if value is None:
        return None
    s = " ".join(str(value).split())
    return None if not s or s in EMPTY_PLACEHOLDERS else s


def number(value: int | float) -> str:
    """1386.5 → "1386.5", 112400.0 → "112400", -25000.75 → "-25000.75", 1e-7 → "0.0000001"."""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, int):
        return str(value)
    d = Decimal(repr(value)).normalize()  # repr gives the shortest round-trip digits
    s = format(d, "f")
    return "0" if s in ("-0", "0") else s


def excel_datetime(value: datetime | date | time) -> str:
    if isinstance(value, datetime):
        if value.time() == time(0, 0):
            return value.strftime("%Y-%m-%d")
        return value.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(value, date):
        return value.strftime("%Y-%m-%d")
    return value.strftime("%H:%M:%S")


def native(value: object) -> Cell:
    """A cell value from openpyxl/xlrd (already typed) → the text the rest of the app reads."""
    if value is None:
        return None
    if isinstance(value, (datetime, date, time)):
        return excel_datetime(value)
    if isinstance(value, (int, float)):
        return number(value)
    return text(str(value))


def trim_row(row: list[Cell]) -> Row:
    end = len(row)
    while end and row[end - 1] is None:
        end -= 1
    return row[:end]


def trim_trailing_empty_rows(rows: list[Row]) -> list[Row]:
    end = len(rows)
    while end and not rows[end - 1]:
        end -= 1
    return rows[:end]
