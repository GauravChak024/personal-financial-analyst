"""The shape every reader returns."""

from __future__ import annotations

from dataclasses import dataclass, field

from ai.extract.cells import Row


@dataclass
class RawSheet:
    name: str
    rows: list[Row]
    row_pages: list[int] | None = None  # PDF only: 1-based page of each row


@dataclass
class ReadResult:
    kind: str  # csv | xls | xlsx | pdf
    sheets: list[RawSheet]
    warnings: list[str] = field(default_factory=list)
    # PDF only: every money-like number printed anywhere in the document, in paise. Lets Node confirm a card
    # statement (no running balance) by finding its computed debit/credit totals in the statement's own summary.
    document_amounts_paise: list[int] = field(default_factory=list)
