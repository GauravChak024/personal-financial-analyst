"""Reads .xlsx workbooks: the saved values, not the formulas."""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

from ai.errors import WorkerError
from ai.extract import cells
from ai.extract.types import RawSheet, ReadResult


def read(path: Path) -> ReadResult:
    from openpyxl import load_workbook
    from openpyxl.utils.exceptions import InvalidFileException

    try:  # from bytes: openpyxl refuses paths whose extension isn't .xlsx (uploads are named <sha256>.<ext>)
        wb = load_workbook(io.BytesIO(path.read_bytes()), read_only=True, data_only=True)
    except (zipfile.BadZipFile, InvalidFileException, KeyError, ValueError, OSError) as e:
        raise WorkerError("unsupported_file", f"not a readable .xlsx workbook ({type(e).__name__})") from None
    warnings: list[str] = []
    sheets: list[RawSheet] = []
    try:
        for ws in wb.worksheets:
            rows = [cells.trim_row([cells.native(v) for v in r]) for r in ws.iter_rows(values_only=True)]
            rows = cells.trim_trailing_empty_rows(rows)
            if rows:
                sheets.append(RawSheet(ws.title, rows))
            else:
                warnings.append(f"sheet {ws.title!r} is empty; skipped")
    finally:
        wb.close()
    return ReadResult("xlsx", sheets, warnings)
