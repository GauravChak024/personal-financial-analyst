"""Finds the tables of sales in a broker report. Intraday trades and fund sheets are left out."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from ai.extract.cells import Row
from ai.extract.header import guess_header
from ai.layout import detect
from ai.values import is_date_like, is_number_like

PNL_WORDS = re.compile(r"isin|symbol|scrip|stock|security|buy|sell|purchase|sale|entry|exit|quantity|qty|date|"
                       r"profit|gain|p&l|pnl|value|price|cost|consideration", re.I)
EXCLUDED_SECTION = re.compile(r"intraday|speculat|f&o|fno|future|option|derivative|currency|commodit|buy ?back|"
                              r"mutual fund", re.I)
SKIPPED_SHEET = re.compile(r"mutual|f&o|fno|derivative|commodit|currency|intraday|speculat|dividend|ledger|charges",
                           re.I)
SHORT = re.compile(r"short[\s-]*term", re.I)
LONG = re.compile(r"long[\s-]*term", re.I)
SCAN_ROWS = 60


@dataclass
class Table:
    sheet: str
    rows: list[Row]
    header_index: int
    header: list[str]
    lot_rows: list[int]  # indices into rows
    term_of_row: dict[int, str | None]  # "short" | "long" | None (the section title's label)
    excluded: list[str] = field(default_factory=list)  # titles of sections left out
    facts: detect.Facts | None = None

    def lots_view(self) -> list[Row]:
        """Header + lot rows only: what the layout detector, masking and the prompt see."""
        return [list(self.rows[self.header_index]), *(self.rows[i] for i in self.lot_rows)]


def find_table(sheets: list[dict]) -> tuple[Table, list[str]]:
    """The sheet with the best lot table. Returns (table, warnings); raises ValueError when there is none."""
    warnings: list[str] = []
    best: Table | None = None
    for sheet in sheets:
        name, rows = sheet["name"], sheet["rows"]
        if SKIPPED_SHEET.search(name):
            warnings.append(f"sheet {name!r} skipped (not listed shares; mutual funds come from the CAS)")
            continue
        table = read_table(name, rows)
        if table is None:
            continue
        if best is None or len(table.lot_rows) > len(best.lot_rows):
            if best is not None:
                warnings.append(f"sheet {best.sheet!r} skipped (fewer lots than {name!r})")
            best = table
        else:
            warnings.append(f"sheet {name!r} skipped (fewer lots than {best.sheet!r})")
    if best is None:
        raise ValueError("no table of sold lots (dates, quantities, buy and sell values) found")
    if best.excluded:
        warnings.append("left out (not capital gains or not listed shares): " + ", ".join(best.excluded))
    return best, warnings


def read_table(sheet: str, rows: list[Row]) -> Table | None:
    h = header_index(rows)
    if h is None:
        return None
    header = [c or "" for c in rows[h]]
    key = _key(rows[h])
    lot_rows: list[int] = []
    term: dict[int, str | None] = {}
    above = _title_above(rows, h)
    skipping = _title_excludes(above)
    excluded: list[str] = [above] if skipping and above else []
    current_term = _term(above)
    for i in range(h + 1, len(rows)):
        row = rows[i]
        if _key(row) == key:
            continue  # the header repeated for the next section
        title = _title(row)
        if title is not None:
            skipping = _title_excludes(title)
            current_term = _term(title)
            if skipping:
                excluded.append(title)
            continue
        if skipping or not _is_lot(row):
            continue
        lot_rows.append(i)
        term[i] = current_term
    if not lot_rows:
        return None
    table = Table(sheet, rows, h, header, lot_rows, term, excluded)
    table.facts = detect.analyse(table.lots_view(), 0)
    return table


def header_index(rows: list[Row]) -> int | None:
    """The usual guess when it looks like a P&L header, else the best-scoring P&L header candidate."""
    first = guess_header(rows[:SCAN_ROWS])
    candidates = [i for i, r in enumerate(rows[:SCAN_ROWS]) if _header_like(r) and _dated_below(rows, i)]
    if first is not None and first not in candidates and _header_like(rows[first]):
        candidates.append(first)
    if not candidates:
        return None
    return max(candidates, key=lambda i: (sum(1 for c in rows[i] if c and PNL_WORDS.search(c)), -i))


def _header_like(row: Row) -> bool:
    filled = [c for c in row if c]
    if len(filled) < 4:
        return False
    numeric = sum(1 for c in filled if is_number_like(c) or is_date_like(c))
    return numeric * 2 < len(filled) and sum(1 for c in filled if PNL_WORDS.search(c)) >= 3


def _dated_below(rows: list[Row], i: int) -> bool:
    return any(_is_lot(r) for r in rows[i + 1:i + 12])


def _is_lot(row: Row) -> bool:
    return sum(1 for c in row if c) >= 4 and any(c and is_date_like(c) for c in row)


def _title(row: Row) -> str | None:
    filled = [c for c in row if c]
    if len(filled) == 1 and not is_number_like(filled[0]) and not is_date_like(filled[0]):
        return filled[0]
    return None


def _title_above(rows: list[Row], h: int) -> str | None:
    for i in range(h - 1, max(-1, h - 3), -1):
        if rows[i]:
            return _title(rows[i])
    return None


def _title_excludes(title: str | None) -> bool:
    return bool(title and EXCLUDED_SECTION.search(title))


def _term(title: str | None) -> str | None:
    if not title:
        return None
    if SHORT.search(title):
        return "short"
    if LONG.search(title):
        return "long"
    return None


def _key(row: Row) -> tuple[str, ...]:
    return tuple((c or "").strip().lower() for c in row)
