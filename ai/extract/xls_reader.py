"""Reads old .xls workbooks."""

from __future__ import annotations

from pathlib import Path

from ai.errors import WorkerError, password_protected
from ai.extract import cells
from ai.extract.types import RawSheet, ReadResult


def read(path: Path) -> ReadResult:
    import xlrd
    from xlrd.biffh import XLRDError

    try:
        book = xlrd.open_workbook(str(path), on_demand=True)
    except XLRDError as e:
        if "encrypted" in str(e).lower():
            raise password_protected("Excel file") from None
        raise WorkerError("unsupported_file", "not a readable .xls workbook") from None
    warnings: list[str] = []
    sheets: list[RawSheet] = []
    try:
        for i in range(book.nsheets):
            sh = book.sheet_by_index(i)
            rows = [cells.trim_row([_cell(book, sh.cell(r, c)) for c in range(sh.ncols)]) for r in range(sh.nrows)]
            rows = cells.trim_trailing_empty_rows(rows)
            if rows:
                sheets.append(RawSheet(sh.name, rows))
            else:
                warnings.append(f"sheet {sh.name!r} is empty; skipped")
            book.unload_sheet(i)
    finally:
        book.release_resources()
    return ReadResult("xls", sheets, warnings)


def _cell(book, c) -> cells.Cell:
    import xlrd

    if c.ctype == xlrd.XL_CELL_DATE:
        try:
            return cells.excel_datetime(xlrd.xldate_as_datetime(c.value, book.datemode))
        except (xlrd.xldate.XLDateError, ValueError, OverflowError):
            return cells.number(c.value)
    if c.ctype == xlrd.XL_CELL_NUMBER:
        return cells.number(c.value)
    if c.ctype == xlrd.XL_CELL_BOOLEAN:
        return "TRUE" if c.value else "FALSE"
    if c.ctype == xlrd.XL_CELL_TEXT:
        return cells.text(c.value)
    return None  # empty, blank, error
