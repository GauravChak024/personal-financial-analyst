"""Turns words on a PDF page into rows and columns, for statements without ruled lines.

Column borders are the white gaps under the header that no word crosses, so an empty Debit cell stays empty. A
transaction printed over several lines is put back together by spacing: lines close together belong together, and the
one with a date is the transaction.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass

from ai.extract import cells
from ai.extract.header import guess_header, header_score
from ai.values import is_date_like, is_number_like

LINE_TOLERANCE = 3.0  # points: words whose tops differ by less are on the same line
SPLIT_MIN_LINES = 2  # a header split needs data on both sides of the empty strip in at least this many lines
# (fixed, not a share: a statement may have only a few deposits, and its Deposit column must still split off)
SUMMARY = re.compile(r"opening\s*balance|closing\s*balance|brought\s*forward|carried\s*forward|\bb/f\b|\bc/f\b|"
                     r"^total|grand\s*total|statement\s*summary", re.IGNORECASE)


@dataclass
class Word:
    text: str
    x0: float
    x1: float
    top: float
    size: float


@dataclass
class Line:
    page: int
    words: list[Word]

    @property
    def top(self) -> float:
        return min(w.top for w in self.words)


def group_lines(words: list[Word], page: int) -> list[Line]:
    lines: list[Line] = []
    for w in sorted(words, key=lambda w: (round(w.top, 1), w.x0)):
        if lines and abs(lines[-1].top - w.top) < LINE_TOLERANCE:
            lines[-1].words.append(w)
        else:
            lines.append(Line(page, [w]))
    for ln in lines:
        ln.words.sort(key=lambda w: w.x0)
    return lines


def gap_groups(line: Line) -> list[list[Word]]:
    """Group a line's words wherever the gap between words is wider than ~1.5 spaces."""
    out: list[list[Word]] = []
    for w in line.words:
        if out and w.x0 - out[-1][-1].x1 <= max(3.0, 0.45 * w.size):
            out[-1].append(w)
        else:
            out.append([w])
    return out


def gap_cells(line: Line) -> list[tuple[str, float, float]]:
    """Split a line into (text, x0, x1) cells wherever the gap between words is wider than ~1.5 spaces."""
    return [_cell(ws) for ws in gap_groups(line)]


def _cell(ws: list[Word]) -> tuple[str, float, float]:
    return (" ".join(w.text for w in ws), ws[0].x0, ws[-1].x1)


def rows_from_lines(lines: list[Line]) -> tuple[list[cells.Row], list[int]]:
    """All lines of all pages → rows; lines after the header are cut into the header's columns."""
    gap_rows = [[cells.text(t) for t, _, _ in gap_cells(ln)] for ln in lines]
    h = guess_header(gap_rows)
    if h is None:
        return [cells.trim_row(r) for r in gap_rows], [ln.page for ln in lines]
    body_lines = [ln for ln in lines[h + 1:] if not _is_prose(ln, gap_cells(lines[h]))]
    header = split_header(lines[h], body_lines)
    body = [w for ln in body_lines for w in ln.words]
    bounds = [_boundary(header[i][2], header[i + 1][1], body) for i in range(len(header) - 1)]
    rows = [cells.trim_row(r) for r in gap_rows[:h]] + [cells.trim_row([cells.text(t) for t, _, _ in header])]
    pages = [ln.page for ln in lines[:h + 1]]
    for row, page in records(lines[h + 1:], header, bounds):
        rows.append(cells.trim_row(row))
        pages.append(page)
    return rows, pages


@dataclass
class _Rec:
    lines: list[int]  # indexes into the body lines
    page: int


def records(lines: list[Line], header: list[tuple[str, float, float]], bounds: list[float]) -> list[tuple[cells.Row, int]]:
    """Body lines → one row per transaction. Prose and summary lines stay rows of their own."""
    if not lines:
        return []
    cut = [_columns_x(ln, bounds) for ln in lines]
    cols = [c for c, _ in cut]
    edges = [e for _, e in cut]
    gaps = _gaps(lines)
    size = statistics.median(w.size for ln in lines for w in ln.words)
    same_page = [g for g in gaps[1:] if g is not None]
    base = sorted(same_page)[len(same_page) // 4] if same_page else 0.0
    tight = base + 0.5 * size
    wide = [g for g in same_page if g > tight]
    attach_max = 1.5 * statistics.median(wide) if wide else tight

    def solo(i: int) -> bool:
        return _is_prose(lines[i], header) or _is_summary(cols[i]) or header_score(cols[i]) >= 3

    clusters: list[list[int]] = []
    for i in range(len(lines)):
        g = gaps[i]
        starts_new = not clusters or g is None or g > tight or solo(i) or solo(clusters[-1][-1])
        if starts_new:
            clusters.append([i])
        else:
            clusters[-1].append(i)

    out: list[_Rec] = []
    for cl in clusters:
        first, page = cl[0], lines[cl[0]].page
        if len(cl) == 1 and solo(first):
            out.append(_Rec([first], page))
            continue
        dated = [i for i in cl if _is_txn_line(cols[i])]
        if not dated:
            prev = out[-1] if out else None
            g = gaps[first]
            if prev and prev.page == page and g is not None and g <= attach_max \
                    and any(_is_txn_line(cols[i]) for i in prev.lines):
                prev.lines.extend(cl)  # continues the transaction above ("Chq: …" lines)
            else:
                out.extend(_Rec([i], page) for i in cl)
            continue
        if len(dated) == 1:
            out.append(_Rec(list(cl), page))
            continue
        out.extend(_Rec([i], page) for i in cl if i < dated[0])
        for k, d in enumerate(dated):
            end = dated[k + 1] if k + 1 < len(dated) else cl[-1] + 1
            out.append(_Rec(list(range(d, end)), page))
    col_right: list[float | None] = [max((x for e in edges if j < len(e) and (x := e[j]) is not None), default=None)
                                      for j in range(len(bounds) + 1)]
    return [(_merge([cols[i] for i in r.lines], [edges[i] for i in r.lines], col_right, size), r.page) for r in out]


def _gaps(lines: list[Line]) -> list[float | None]:
    """Vertical space above each line (None at the start of a page)."""
    out: list[float | None] = [None]
    for prev, ln in zip(lines, lines[1:]):
        out.append(None if ln.page != prev.page else ln.top - _bottom(prev))
    return out


def _bottom(line: Line) -> float:
    return max(w.top + w.size for w in line.words)


def _is_txn_line(row: list[cells.Cell]) -> bool:
    """A line that starts a transaction: a date in its first two columns and an amount somewhere after it."""
    return any(c and is_date_like(c) for c in row[:2]) and any(c and is_number_like(c) for c in row[1:])


def _is_summary(row: list[cells.Cell]) -> bool:
    return any(c and SUMMARY.search(c) for c in row)


def _merge(rows: list[list[cells.Cell]], edges: list[list[float | None]], col_right: list[float | None],
           size: float) -> cells.Row:
    """Column-wise join of a transaction's lines, top to bottom. A line that runs to its column's right edge was
    hard-wrapped (often mid-word, e.g. a long UPI string), so the next line joins it without a space."""
    width = max(len(r) for r in rows)
    out: list[cells.Cell] = []
    for j in range(width):
        text, prev_edge = "", None
        for r, e in zip(rows, edges):
            piece = r[j] if j < len(r) else None
            if not piece:
                continue
            right = col_right[j] if j < len(col_right) else None
            full = prev_edge is not None and right is not None and prev_edge >= right - 0.6 * size
            text = piece if not text else text + ("" if full else " ") + piece
            prev_edge = e[j]
        out.append(cells.text(text))
    return out


def split_header(header: Line, body_lines: list[Line]) -> list[tuple[str, float, float]]:
    """Header cells by gaps, each split again where the data below shows two columns under it."""
    groups = gap_groups(header)
    body = [w for ln in body_lines for w in ln.words]
    need = SPLIT_MIN_LINES
    cells_out: list[tuple[str, float, float]] = []
    for g, words in enumerate(groups):
        left_limit = groups[g - 1][-1].x1 if g else float("-inf")
        right_limit = groups[g + 1][0].x0 if g + 1 < len(groups) else float("inf")
        start = 0
        for k in range(len(words) - 1):
            a, b = words[k], words[k + 1]
            lo, hi = (a.x0 + a.x1) / 2, (b.x0 + b.x1) / 2
            x = _boundary(lo, hi, body)
            if sum(1 for w in body if w.x0 <= x <= w.x1) > 0:
                continue  # data crosses here: one column
            prev_cut = (words[start].x0 + words[start - 1].x1) / 2 if start else left_limit
            left = _lines_with_content(body_lines, max(prev_cut, left_limit), x)
            right = _lines_with_content(body_lines, x, right_limit)
            if left >= need and right >= need:
                cells_out.append(_cell(words[start:k + 1]))
                start = k + 1
        cells_out.append(_cell(words[start:]))
    return cells_out


def _lines_with_content(lines: list[Line], lo: float, hi: float) -> int:
    return sum(1 for ln in lines if any(lo < (w.x0 + w.x1) / 2 < hi for w in ln.words))


def _boundary(lo: float, hi: float, words: list[Word]) -> float:
    """Centre of the longest run of x positions in [lo, hi] crossed by the fewest words (ideally none)."""
    if hi - lo < 2:
        return (lo + hi) / 2
    xs = [lo + k for k in range(int(hi - lo) + 1)]
    crossings = [sum(1 for w in words if w.x0 <= x <= w.x1) for x in xs]
    least = min(crossings)
    best: tuple[int, int] = (0, 0)  # (length, start) of the longest run at the minimum
    k = 0
    while k < len(xs):
        if crossings[k] == least:
            start = k
            while k < len(xs) and crossings[k] == least:
                k += 1
            best = max(best, (k - start, start))
        else:
            k += 1
    length, start = best
    return (xs[start] + xs[start + length - 1]) / 2



def _columns_x(line: Line, bounds: list[float]) -> tuple[list[cells.Cell], list[float | None]]:
    """The line cut into columns, plus each column's right edge on this line (None if empty)."""
    cols: list[list[Word]] = [[] for _ in range(len(bounds) + 1)]
    for w in line.words:
        centre = (w.x0 + w.x1) / 2
        cols[sum(1 for b in bounds if centre > b)].append(w)
    return [cells.text(" ".join(w.text for w in c)) for c in cols], [c[-1].x1 if c else None for c in cols]


def _is_prose(line: Line, header: list[tuple[str, float, float]]) -> bool:
    """A footer sentence ("This is a computer generated statement.") is one gap-cell wider than two columns:
    keep it whole instead of cutting it into column pieces."""
    pieces = gap_cells(line)
    if len(pieces) != 1:
        return False
    _, x0, x1 = pieces[0]
    spanned = sum(1 for _, hx0, hx1 in header if hx1 > x0 and hx0 < x1)
    return spanned > 2
