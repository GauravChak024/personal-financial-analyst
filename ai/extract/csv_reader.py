"""Reads CSV files, whatever their encoding and separator."""

from __future__ import annotations

import csv
import io
from pathlib import Path

from ai.extract import cells
from ai.extract.types import RawSheet, ReadResult

DELIMITERS = ",;\t|"


def read(path: Path) -> ReadResult:
    warnings: list[str] = []
    data = path.read_bytes()
    try:
        content = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        content = data.decode("cp1252", errors="replace")
        warnings.append("file is not UTF-8; read as Windows-1252")
    delimiter = _delimiter(content)
    if delimiter != ",":
        warnings.append(f"delimiter is {delimiter!r}")
    rows = [cells.trim_row([cells.text(v) for v in r]) for r in csv.reader(io.StringIO(content), delimiter=delimiter)]
    return ReadResult("csv", [RawSheet("csv", cells.trim_trailing_empty_rows(rows))], warnings)


def _delimiter(content: str) -> str:
    """The delimiter that splits the most of the first 60 lines into the same number (≥ 2) of fields.
    (csv.Sniffer is thrown off by the one-cell preamble lines bank exports start with.)"""
    lines = content.splitlines()[:60]
    best, best_score = ",", 0
    for d in DELIMITERS:
        widths = [len(r) for r in csv.reader(lines, delimiter=d) if len(r) >= 2]
        score = max((widths.count(w) for w in set(widths)), default=0)
        if score > best_score:
            best, best_score = d, score
    return best
