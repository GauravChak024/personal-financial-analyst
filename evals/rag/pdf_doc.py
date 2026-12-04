"""Writes a made-up document as a PDF with headings, tables, page headers and footers, and says what landed on which page."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from evals.synthetic.pdf_writer import Page, text_width, write_pdf

WIDTH, HEIGHT = 595, 842
MARGIN_X, TOP, BOTTOM = 60, 70, 780
BODY = 10
HEADING_SIZE = {1: 16, 2: 13, 3: 11}


@dataclass
class Heading:
    text: str
    level: int = 2


@dataclass
class Para:
    text: str


@dataclass
class Table:
    caption: str
    rows: list[list[str]]


Item = Heading | Para | Table


def wrap(text: str, size: float, width: float) -> list[str]:
    lines: list[str] = []
    cur = ""
    for word in text.split():
        trial = f"{cur} {word}".strip()
        if cur and text_width(trial, size) > width:
            lines.append(cur)
            cur = word
        else:
            cur = trial
    if cur:
        lines.append(cur)
    return lines or [""]


class _Writer:
    def __init__(self, running_header: str):
        self.pages: list[Page] = []
        self.header = running_header
        self.y = 0.0
        self.new_page()

    def new_page(self) -> None:
        self.pages.append(Page(width=WIDTH, height=HEIGHT))
        if self.header:
            self.page.text(MARGIN_X, 40, self.header, size=8)
        self.y = TOP

    @property
    def page(self) -> Page:
        return self.pages[-1]

    def need(self, height: float) -> None:
        if self.y + height > BOTTOM:
            self.new_page()

    def heading(self, h: Heading) -> int:
        size = HEADING_SIZE.get(h.level, BODY + 1)
        self.need(size * 2 + BODY * 3)  # keep a heading with the start of its section
        start = len(self.pages)
        self.y += size * 0.8
        for ln in wrap(h.text, size, WIDTH - 2 * MARGIN_X):
            self.page.text(MARGIN_X, self.y + size, ln, size=size, bold=True)
            self.y += size * 1.35
        self.y += 4
        return start

    def para(self, p: Para) -> int:
        self.need(BODY * 1.4)
        start = len(self.pages)
        for ln in wrap(p.text, BODY, WIDTH - 2 * MARGIN_X):
            self.need(BODY * 1.4)
            self.page.text(MARGIN_X, self.y + BODY, ln, size=BODY)
            self.y += BODY * 1.4
        self.y += BODY * 0.9
        return start

    def table(self, t: Table) -> int:
        cols = max(len(r) for r in t.rows)
        col_w = (WIDTH - 2 * MARGIN_X) / cols
        size = 9
        wrapped = [[wrap(c, size, col_w - 8) for c in r] for r in t.rows]
        heights = [max(len(c) for c in r) * size * 1.3 + 6 for r in wrapped]
        self.need(BODY * 2 + sum(heights[:3]))
        start = len(self.pages)
        self.y += 4
        self.page.text(MARGIN_X, self.y + BODY, t.caption, size=BODY, bold=True)
        self.y += BODY * 1.8
        top = self.y
        x_right = MARGIN_X + cols * col_w
        self.page.line(MARGIN_X, top, x_right, top)
        row_tops = [top]
        for r, h in zip(wrapped, heights):
            if self.y + h > BOTTOM:  # continue the table on a new page (a second ruled table there)
                self._grid(row_tops, cols, col_w)
                self.new_page()
                top = self.y
                self.page.line(MARGIN_X, top, x_right, top)
                row_tops = [top]
            for j, cell in enumerate(r):
                for k, ln in enumerate(cell):
                    self.page.text(MARGIN_X + j * col_w + 4, self.y + 3 + size + k * size * 1.3, ln, size=size)
            self.y += h
            self.page.line(MARGIN_X, self.y, x_right, self.y)
            row_tops.append(self.y)
        self._grid(row_tops, cols, col_w)
        self.y += BODY * 1.5
        return start

    def _grid(self, row_tops: list[float], cols: int, col_w: float) -> None:
        for j in range(cols + 1):
            self.page.line(MARGIN_X + j * col_w, row_tops[0], MARGIN_X + j * col_w, row_tops[-1])


def write_document(path: Path, items: list[Item], running_header: str = "", password: str | None = None) -> list[int]:
    """Writes the PDF; returns the 1-based page each item starts on."""
    w = _Writer(running_header)
    pages: list[int] = []
    for it in items:
        if isinstance(it, Heading):
            pages.append(w.heading(it))
        elif isinstance(it, Para):
            pages.append(w.para(it))
        else:
            pages.append(w.table(it))
    total = len(w.pages)
    for i, p in enumerate(w.pages, 1):
        p.text(WIDTH / 2 - 25, HEIGHT - 30, f"Page {i} of {total}", size=8)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_pdf(path, w.pages, password=password)
    return pages
