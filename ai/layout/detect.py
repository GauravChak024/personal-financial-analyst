"""What code can tell about a layout on its own: date format, number format, which columns hold amounts."""

from __future__ import annotations

from dataclasses import dataclass, field

from ai.extract.cells import Row
from ai.values import amount, date_formats, is_date_like

MOSTLY = 0.9  # share of a column's values that must agree for the column to get a kind


@dataclass
class Column:
    index: int
    name: str
    kind: str = "empty"  # date | amount | reference | text | empty
    filled: int = 0
    date_formats: list[str] = field(default_factory=list)
    suffixed: int = 0
    negative: int = 0
    commas: int = 0


@dataclass
class Facts:
    header_index: int
    header: list[str]
    columns: list[Column]
    record_rows: list[int]  # indices of rows that look like transactions (a date and ≥ 2 filled cells)
    number_format: str
    amount_style: str | None  # None: the values don't decide it; the model picks
    style_evidence: str
    exclusive_pairs: list[tuple[int, int]]

    def names(self, *kinds: str) -> list[str]:
        return [c.name for c in self.columns if c.kind in kinds and c.name]

    def column(self, name: str | None) -> Column | None:
        return next((c for c in self.columns if name and c.name == name), None)


def analyse(rows: list[Row], header_index: int) -> Facts:
    header = [c or "" for c in rows[header_index]]
    records = [i for i in range(header_index + 1, len(rows)) if _is_record(rows[i])]
    columns = [_column(j, name, [v for i in records if j < len(rows[i]) and (v := rows[i][j])])
               for j, name in enumerate(header)]
    amounts = [c for c in columns if c.kind == "amount"]
    number_format = "indian_commas" if any(c.commas for c in amounts) else "plain"
    pairs = _exclusive_pairs(rows, records, amounts)
    style, evidence = _amount_style(amounts, pairs, columns)
    return Facts(header_index, header, columns, records, number_format, style, evidence, pairs)


def has_continuation_rows(rows: list[Row], header_index: int, date_index: int, narration_index: int) -> bool:
    previous_is_txn = False
    for row in rows[header_index + 1:]:
        filled = [j for j, c in enumerate(row) if c]
        if filled == [narration_index] and previous_is_txn:
            return True
        previous_is_txn = date_index < len(row) and is_date_like(row[date_index])
    return False


def _is_record(row: Row) -> bool:
    return sum(1 for c in row if c) >= 2 and any(is_date_like(c) for c in row)


def _column(index: int, name: str, values: list[str]) -> Column:
    col = Column(index, name, filled=len(values))
    if not values:
        return col
    need = MOSTLY * len(values)
    if sum(1 for v in values if is_date_like(v)) >= need:
        col.kind = "date"
        common = set(date_formats(values[0]))
        for v in values[1:]:
            common &= set(date_formats(v))
        col.date_formats = [f for f in date_formats(values[0]) if f in common]
        return col
    parsed = [a for a in (amount(v) for v in values) if a]
    if len(parsed) >= need:
        col.suffixed = sum(1 for a in parsed if a.suffix)
        col.negative = sum(1 for a in parsed if a.negative)
        col.commas = sum(1 for a in parsed if a.has_commas)
        plain_ints = all(not (a.suffix or a.has_commas or a.has_fraction) for a in parsed)
        digits = sorted(a.int_digits for a in parsed)
        col.kind = "reference" if plain_ints and digits[len(digits) // 2] >= 8 else "amount"
        return col
    col.kind = "text"
    return col


def _exclusive_pairs(rows: list[Row], records: list[int], amounts: list[Column]) -> list[tuple[int, int]]:
    """Two amount columns where every transaction row has exactly one of them filled (debit vs credit)."""
    def filled(i: int, j: int) -> bool:
        return j < len(rows[i]) and bool(rows[i][j])

    pairs = []
    for a in amounts:
        for b in amounts:
            if a.index < b.index and a.filled and b.filled and records and all(
                    filled(i, a.index) != filled(i, b.index) for i in records):
                pairs.append((a.index, b.index))
    return pairs


def _amount_style(amounts: list[Column], pairs: list[tuple[int, int]], columns: list[Column]) -> tuple[str | None, str]:
    for c in amounts:
        if c.suffixed * 2 >= c.filled:
            return "amount_with_dr_cr_suffix", f'values in "{c.name}" end in Dr/Cr'
    if pairs:
        a, b = pairs[0]
        return "debit_credit_columns", (f'"{columns[a].name}" and "{columns[b].name}" are never filled on the same '
                                        "row, and one of them is filled on every transaction row")
    for c in amounts:
        if c.negative and c.negative < c.filled:
            return "signed_amount", f'"{c.name}" has both negative and positive values'
    return None, "the values don't decide it"
