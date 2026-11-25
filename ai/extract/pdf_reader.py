"""Reads text PDFs: ruled tables if the page has them, else word positions. A PDF that needs a password is refused."""

from __future__ import annotations

from pathlib import Path

from ai.errors import WorkerError, password_protected
from ai.extract import cells, pdf_layout
from ai.extract.types import RawSheet, ReadResult
from ai.values import amount, is_date_like

MAX_DOCUMENT_AMOUNTS = 5000


def read(path: Path) -> ReadResult:
    import pdfplumber
    from pdfminer.pdfdocument import PDFPasswordIncorrect
    from pdfplumber.utils.exceptions import PdfminerException

    try:
        pdf = pdfplumber.open(path, password="")
    except PdfminerException as e:
        if e.args and isinstance(e.args[0], PDFPasswordIncorrect):
            raise password_protected("PDF") from None
        raise WorkerError("unsupported_file", "not a readable PDF") from None
    with pdf:
        if not any(page.chars for page in pdf.pages):
            raise WorkerError("scanned_pdf", "this PDF has no text layer (scanned); export a text PDF, CSV or Excel")
        tables = [(page.page_number, t) for page in pdf.pages for t in _ruled_tables(page)]
        family = transaction_tables(tables)
        if family:  # a ruled transaction table: trust the rulings
            rows, pages = _family_rows(family)
            warnings = ["read from ruled tables"]
            dropped = len(tables) - len(family)
            if dropped:
                warnings.append(f"{dropped} other ruled table(s) ignored (summaries)")
        else:
            lines = [ln for page in pdf.pages for ln in pdf_layout.group_lines(_words(page), page.page_number)]
            rows, pages = pdf_layout.rows_from_lines(lines)
            warnings = ["read from text positions (no ruled table)"]
        amounts = document_amounts(" ".join(page.extract_text() or "" for page in pdf.pages))
    return ReadResult("pdf", [RawSheet("pdf", rows, pages)], warnings, amounts)


def document_amounts(text: str) -> list[int]:
    """Every number in the text that reads as money ("1,149.90", "3414.35", "15000"), in paise, deduplicated."""
    import re

    seen: set[int] = set()
    for tok in re.findall(r"\d[\d,]*(?:\.\d{1,2})?", text):
        a = amount(tok)
        if a is not None and a.paise > 0:
            seen.add(a.paise)
            if len(seen) >= MAX_DOCUMENT_AMOUNTS:
                break
    return sorted(seen)


def _ruled_tables(page) -> list[list[cells.Row]]:
    tables = sorted((t for t in page.find_tables() if len(t.rows) >= 2), key=lambda t: t.bbox[1])
    return [[[cells.text(v) for v in r] for r in t.extract()] for t in tables]


def transaction_tables(tables: list[tuple[int, list[cells.Row]]]) -> list[tuple[int, list[cells.Row]]]:
    """The ruled tables that hold the transactions: tables with the same column count form a family (one table
    continued over pages); the family with the most dated rows wins. Account-summary boxes are left out. Empty when
    no table has dated rows (then the text-position reader is used)."""
    width = lambda t: max((len(r) for r in t), default=0)  # noqa: E731
    dated = lambda t: sum(1 for r in t if any(c and is_date_like(c) for c in r[:3]))  # noqa: E731
    by_width: dict[int, list[tuple[int, list[cells.Row]]]] = {}
    for page, t in tables:
        by_width.setdefault(width(t), []).append((page, t))
    best = max(by_width.values(), key=lambda fam: sum(dated(t) for _, t in fam), default=[])
    return best if sum(dated(t) for _, t in best) >= 2 else []


def _family_rows(family: list[tuple[int, list[cells.Row]]]) -> tuple[list[cells.Row], list[int]]:
    rows: list[cells.Row] = []
    pages: list[int] = []
    for page, t in family:
        for r in t:
            rows.append(r)
            pages.append(page)
    rows = name_missing_columns(rows)
    return [cells.trim_row(r) for r in rows], pages


def name_missing_columns(rows: list[cells.Row]) -> list[cells.Row]:
    """A ruled table whose header row lost most of its names (real SBI PDFs keep only "Balance") gets placeholders
    "Column 1"… for the blanks, so the header can still be found; the column meanings come from the values."""
    for i, r in enumerate(rows[:5]):
        nxt = rows[i + 1] if i + 1 < len(rows) else []
        if any(c and is_date_like(c) for c in nxt[:3]) and not any(c and is_date_like(c) for c in r):
            if sum(1 for c in r if c) < 3:
                width = max(len(x) for x in rows)
                named = [(r[j] if j < len(r) and r[j] else f"Column {j + 1}") for j in range(width)]
                return rows[:i] + [named] + rows[i + 1:]
            return rows
    return rows


def _words(page) -> list[pdf_layout.Word]:
    return [pdf_layout.Word(w["text"], w["x0"], w["x1"], w["top"], w.get("size") or (w["bottom"] - w["top"]))
            for w in page.extract_words(keep_blank_chars=False, extra_attrs=["size"])]
