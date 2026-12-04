"""Reads a PDF into headings, paragraphs and tables. Headings are found by font size; lines repeated at the top or bottom
of the pages are dropped.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from ai.errors import WorkerError
from ai.rag.types import Block, ParsedDoc

LINE_TOLERANCE = 3.0  # points
MARGIN = 0.08  # share of the page height treated as header/footer margin
HEADING_MAX_CHARS = 120
KEYWORD_HEADING = re.compile(r"^(section|chapter|part|schedule|article|clause|annexure)\s+[\dIVXLC]+\b", re.I)
LEADING_NUMBER = re.compile(r"^(\d+(?:\.\d+)*)\.?\s+\S")
NEW_ITEM = re.compile(r"^([•\-–*]|\(?[a-z0-9ivx]{1,4}[.)])\s+", re.I)
PAGE_NUMBER = re.compile(r"^(page\s*)?\d+(\s*(of|/)\s*\d+)?$", re.I)


@dataclass
class Line:
    page: int
    top: float
    bottom: float
    text: str
    size: float
    bold: bool


def read(path: Path) -> ParsedDoc:
    import pdfplumber
    from pdfminer.pdfdocument import PDFPasswordIncorrect
    from pdfplumber.utils.exceptions import PdfminerException

    try:
        pdf = pdfplumber.open(path, password="")
    except PdfminerException as e:
        if e.args and isinstance(e.args[0], PDFPasswordIncorrect):
            raise WorkerError("password_protected", "this PDF is password-protected. Please upload an open copy "
                                                    "(open it with its password and save a copy without one).") from None
        raise WorkerError("unsupported_type", "not a readable PDF") from None
    with pdf:
        pages = len(pdf.pages)
        lines: list[Line] = []
        tables: list[Table] = []
        for page in pdf.pages:
            found = [t for t in page.find_tables() if len(t.rows) >= 2]
            boxes = [t.bbox for t in found]
            tables += [Table(page.page_number, t.bbox[1], _rows(t.extract())) for t in found]
            words = [w for w in page.extract_words(extra_attrs=["size", "fontname"]) if not _inside(w, boxes)]
            lines += _drop_margins(group_lines(words, page.page_number), float(page.height))
    if not lines and not tables:
        raise WorkerError("empty_document", "this PDF has no text layer (scanned?); upload a text PDF")
    lines = _drop_running(lines, pages)
    return ParsedDoc(to_blocks(lines, tables), pages, [])


def group_lines(words: list[dict], page: int) -> list[Line]:
    rows: list[list[dict]] = []
    for w in sorted(words, key=lambda w: (round(w["top"], 1), w["x0"])):
        if rows and abs(rows[-1][0]["top"] - w["top"]) < LINE_TOLERANCE:
            rows[-1].append(w)
        else:
            rows.append([w])
    out = []
    for r in rows:
        r.sort(key=lambda w: w["x0"])
        out.append(Line(page, min(w["top"] for w in r), max(w["bottom"] for w in r), " ".join(w["text"] for w in r),
                        max(float(w.get("size") or 0) for w in r), all("bold" in str(w.get("fontname", "")).lower()
                                                                       for w in r)))
    return out


@dataclass
class Table:
    page: int
    top: float
    rows: list[list[str]]
    caption: str | None = None


def to_blocks(lines: list[Line], tables: list[Table]) -> list[Block]:
    """Lines and tables → heading / text / table blocks in reading order (page, then top)."""
    body = _body_size(lines)
    captions = _attach_captions(lines, tables, body)
    heads = {id(ln) for ln in lines if id(ln) not in captions and _is_heading(ln, body)}
    sizes = sorted({round(ln.size) for ln in lines if id(ln) in heads}, reverse=True)
    items: list[Line | Table] = [ln for ln in lines if id(ln) not in captions] + list(tables)
    items.sort(key=lambda it: (it.page, it.top))
    blocks: list[Block] = []
    prev: Line | None = None  # the last line added to an open paragraph
    for it in items:
        if isinstance(it, Table):
            text = "\n".join(" | ".join(r) for r in it.rows)
            blocks.append(Block("table", f"{it.caption}\n{text}" if it.caption else text, it.page))
            prev = None
        elif id(it) in heads:
            blocks.append(Block("heading", it.text, it.page, _level(it, sizes)))
            prev = None
        elif prev is not None and _continues(prev, it):
            blocks[-1].text += " " + it.text
            prev = it
        else:
            blocks.append(Block("text", it.text, it.page))
            prev = it
    return blocks


def _rows(table: list[list[str | None]]) -> list[list[str]]:
    return [[" ".join((c or "").split()) for c in r] for r in table if any(c and c.strip() for c in r)]


def _inside(w: dict, boxes: list[tuple[float, float, float, float]]) -> bool:
    cx, cy = (w["x0"] + w["x1"]) / 2, (w["top"] + w["bottom"]) / 2
    return any(x0 <= cx <= x1 and top <= cy <= bottom for x0, top, x1, bottom in boxes)


def _body_size(lines: list[Line]) -> float:
    weight: Counter[float] = Counter()
    for ln in lines:
        weight[round(ln.size, 1)] += len(ln.text)
    return weight.most_common(1)[0][0] if weight else 10.0


def _is_heading(ln: Line, body: float) -> bool:
    text = ln.text.strip()
    if len(text) > HEADING_MAX_CHARS or PAGE_NUMBER.match(text):
        return False
    if KEYWORD_HEADING.match(text) and len(text) <= 80:
        return True
    styled = ln.size >= body + 1.5 or (ln.bold and ln.size >= body - 0.5)
    if not styled:
        return False
    sentence_end = text.endswith((".", ",", ";", ":"))
    return not sentence_end or (LEADING_NUMBER.match(text) is not None and len(text) <= 80)  # "12. Rent paid."


def _level(ln: Line, sizes: list[int]) -> int:
    rank = sizes.index(round(ln.size)) + 1 if round(ln.size) in sizes else len(sizes)
    m = LEADING_NUMBER.match(ln.text)
    return rank + (m.group(1).count(".") if m else 0)


def _continues(prev: Line, ln: Line) -> bool:
    if prev.page != ln.page or NEW_ITEM.match(ln.text):
        return False
    return ln.top - prev.bottom <= 0.8 * max(prev.size, ln.size)


def _attach_captions(lines: list[Line], tables: list[Table], body: float) -> set[int]:
    """Sets each table's caption: the line just above it (within ~2 lines) when it starts "Table" or is short and
    bold. Returns the ids of the caption lines, which leave the paragraph flow."""
    used: set[int] = set()
    for t in tables:
        above = [ln for ln in lines if ln.page == t.page and ln.bottom <= t.top + 1 and t.top - ln.bottom < 2.5 * body]
        if above:
            ln = max(above, key=lambda x: x.bottom)
            if ln.text.lower().startswith("table") or (ln.bold and len(ln.text) <= 80):
                t.caption = ln.text
                used.add(id(ln))
    return used


def _drop_margins(lines: list[Line], height: float) -> list[Line]:
    """Bare page numbers in the top/bottom margin go; other margin lines are kept for the running-header check."""
    return [ln for ln in lines if not (PAGE_NUMBER.match(ln.text.strip()) and _in_margin(ln, height))]


def _drop_running(lines: list[Line], pages: int) -> list[Line]:
    if pages < 2:
        return lines
    norm = lambda t: re.sub(r"\d+", "#", t.strip().lower())  # noqa: E731
    first_last: dict[int, list[Line]] = {}
    for ln in lines:
        first_last.setdefault(ln.page, []).append(ln)
    edge = Counter()
    for page_lines in first_last.values():
        for t in {norm(page_lines[0].text), norm(page_lines[-1].text)}:
            edge[t] += 1
    running = {t for t, n in edge.items() if n >= 2 and n >= pages / 2}
    out = []
    for page_lines in first_last.values():
        for i, ln in enumerate(page_lines):
            if (i == 0 or i == len(page_lines) - 1) and norm(ln.text) in running:
                continue
            out.append(ln)
    return out


def _in_margin(ln: Line, height: float) -> bool:
    return ln.top < MARGIN * height or ln.bottom > (1 - MARGIN) * height
