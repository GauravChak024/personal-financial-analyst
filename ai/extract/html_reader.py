"""Reads "Excel" exports that are really HTML tables."""

from __future__ import annotations

from html.parser import HTMLParser
from pathlib import Path

from ai.extract import cells
from ai.extract.types import RawSheet, ReadResult


class _Rows(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[cells.Row] = []
        self._row: list[cells.Cell] | None = None
        self._cell: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self._end_row()
            self._row = []
        elif tag in ("td", "th"):
            self._end_cell()
            if self._row is None:
                self._row = []
            self._cell = []
        elif tag == "br" and self._cell is not None:
            self._cell.append(" ")

    def handle_endtag(self, tag):
        if tag in ("td", "th"):
            self._end_cell()
        elif tag == "tr":
            self._end_row()

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)

    def _end_cell(self):
        if self._cell is not None and self._row is not None:
            self._row.append(cells.text("".join(self._cell)))
        self._cell = None

    def _end_row(self):
        self._end_cell()
        if self._row is not None:
            self.rows.append(cells.trim_row(self._row))
        self._row = None

    def close(self):
        super().close()
        self._end_row()


def read(path: Path) -> ReadResult:
    data = path.read_bytes()
    try:
        content = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        content = data.decode("cp1252", errors="replace")
    p = _Rows()
    p.feed(content)
    p.close()
    rows = cells.trim_trailing_empty_rows(p.rows)
    return ReadResult("xls", [RawSheet("html", rows)], ["file is an HTML table saved with an Excel extension"])
