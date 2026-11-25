"""Finds a sheet's header row by the words every bank uses, and gives the layout a fingerprint to recognise it again."""

from __future__ import annotations

import hashlib
import re

from ai.extract.cells import Row
from ai.values import is_date_like, is_number_like

SCAN_ROWS = 40
LOOKAHEAD_ROWS = 8  # non-empty rows after a header candidate that may hold the first date
HEADER_WORDS = re.compile(
    r"date|narration|particulars|description|details|remarks|withdraw|debit|deposit|credit|balance|amount|"
    r"chq|cheque|ref", re.IGNORECASE)


def guess_header(rows: list[Row]) -> int | None:
    candidates = [i for i, row in enumerate(rows[:SCAN_ROWS]) if _header_like(row) and _next_has_date(rows, i)]
    if not candidates:
        return None
    return max(candidates, key=lambda i: (header_score(rows[i]), -i))


def header_score(row: Row) -> int:
    """How many cells look like statement column names."""
    return sum(1 for c in row if c and HEADER_WORDS.search(c))


def fingerprint(header_row: Row) -> str:
    key = "|".join((c or "").strip().lower() for c in header_row) + "#" + str(len(header_row))
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _header_like(row: Row) -> bool:
    filled = [c for c in row if c]
    if len(filled) < 3:
        return False
    numeric = sum(1 for c in filled if is_number_like(c) or is_date_like(c))
    return numeric * 2 < len(filled)


def _next_has_date(rows: list[Row], i: int) -> bool:
    following = [row for row in rows[i + 1:i + 1 + 4 * LOOKAHEAD_ROWS] if any(row)][:LOOKAHEAD_ROWS]
    return any(is_date_like(c) for row in following for c in row)
