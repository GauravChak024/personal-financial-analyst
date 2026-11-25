"""POST /extract: finds the file's real type, reads it, and guesses each sheet's header."""

from __future__ import annotations

import hashlib
from pathlib import Path

from ai.errors import WorkerError, password_protected
from ai.extract import csv_reader, html_reader, pdf_reader, xls_reader, xlsx_reader
from ai.extract.filetype import FileType, sniff
from ai.extract.header import fingerprint, guess_header
from ai.extract.types import RawSheet, ReadResult

MAX_BYTES = 50 * 1024 * 1024


def extract_file(path_str: str) -> dict:
    path = Path(path_str)
    if not path.is_file():
        raise WorkerError("not_found", "no such file")
    if path.stat().st_size > MAX_BYTES:
        raise WorkerError("unsupported_file", f"file is larger than {MAX_BYTES // (1024 * 1024)} MB")
    result = _read(path)
    return {
        "kind": result.kind,
        "file_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "sheets": [_sheet(s, result.warnings) for s in result.sheets],
        "warnings": result.warnings,
        "document_amounts_paise": result.document_amounts_paise,
    }


def _read(path: Path) -> ReadResult:
    match sniff(path):
        case FileType.TEXT:
            return csv_reader.read(path)
        case FileType.XLSX:
            return xlsx_reader.read(path)
        case FileType.ENCRYPTED_OOXML:
            raise password_protected("Excel file")
        case FileType.XLS:
            return xls_reader.read(path)
        case FileType.HTML:
            return html_reader.read(path)
        case FileType.PDF:
            return pdf_reader.read(path)
    raise WorkerError("unsupported_file", "not a CSV, XLS, XLSX or PDF file")


def _sheet(s: RawSheet, warnings: list[str]) -> dict:
    h = guess_header(s.rows)
    if h is None:
        h = 0
        warnings.append(f"sheet {s.name!r}: no header row found in the first 40 rows; assumed row 1")
    out: dict = {"name": s.name, "rows": s.rows}
    if s.row_pages is not None:
        out["row_pages"] = s.row_pages
    out["header_guess"] = h
    out["fingerprint"] = fingerprint(s.rows[h] if s.rows else [])
    return out
