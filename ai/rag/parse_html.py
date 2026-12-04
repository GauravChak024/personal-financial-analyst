"""Reads a web page into headings, text and tables, leaving out menus and footers."""

from __future__ import annotations

import html
from html.parser import HTMLParser
from pathlib import Path

from ai.rag.types import Block, ParsedDoc

SKIP = {"script", "style", "nav", "header", "footer", "aside", "form", "noscript", "template", "svg", "iframe",
        "button", "select", "head"}
HEADINGS = {f"h{i}": i for i in range(1, 7)}
TEXT_BLOCKS = {"p", "li", "dt", "dd", "blockquote", "pre", "figcaption"}
BREAKS = {"div", "section", "article", "main", "ul", "ol", "dl", "br", "hr", "body", "tr", "table"}
VOID = {"br", "hr", "img", "input", "meta", "link", "wbr", "source", "area", "base", "col", "embed", "track"}


class _Reader(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[Block] = []
        self.buf: list[str] = []
        self.skip = 0  # depth inside skipped elements
        self.heading: int | None = None
        self.li_prefix = False
        self.table: list[list[str]] | None = None
        self.caption: list[str] | None = None
        self.cell: list[str] | None = None

    # ── tags ──
    def handle_starttag(self, tag: str, attrs) -> None:
        if tag in SKIP:
            if tag not in VOID:
                self.skip += 1
            return
        if self.skip:
            return
        if self.table is not None:
            self._table_start(tag)
            return
        if tag == "table":
            self.flush()
            self.table, self.caption = [], None
        elif tag in HEADINGS:
            self.flush()
            self.heading = HEADINGS[tag]
        elif tag in TEXT_BLOCKS or tag in BREAKS:
            self.flush()
            self.li_prefix = tag == "li"

    def handle_endtag(self, tag: str) -> None:
        if tag in SKIP:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip:
            return
        if self.table is not None:
            self._table_end(tag)
            return
        if tag in HEADINGS or tag in TEXT_BLOCKS or tag in BREAKS:
            self.flush()

    def handle_data(self, data: str) -> None:
        if self.skip:
            return
        if self.cell is not None:
            self.cell.append(data)
        elif self.caption is not None and self.table is not None:
            self.caption.append(data)
        elif self.table is None:
            self.buf.append(data)

    # ── tables ──
    def _table_start(self, tag: str) -> None:
        assert self.table is not None
        if tag == "tr":
            self.table.append([])
        elif tag in ("td", "th"):
            if not self.table:
                self.table.append([])
            self.cell = []
        elif tag == "caption":
            self.caption = []

    def _table_end(self, tag: str) -> None:
        assert self.table is not None
        if tag in ("td", "th") and self.cell is not None:
            self.table[-1].append(_clean("".join(self.cell)))
            self.cell = None
        elif tag == "caption":
            self.caption = self.caption or []
        elif tag == "table":
            rows = [r for r in self.table if any(r)]
            caption = _clean("".join(self.caption or []))
            text = "\n".join(" | ".join(r) for r in rows)
            if text:
                self.blocks.append(Block("table", f"{caption}\n{text}" if caption else text))
            self.table, self.caption = None, None

    def flush(self) -> None:
        text = _clean("".join(self.buf))
        self.buf = []
        if text:
            if self.heading:
                self.blocks.append(Block("heading", text, None, self.heading))
            else:
                self.blocks.append(Block("text", f"• {text}" if self.li_prefix else text))
        self.heading = None
        self.li_prefix = False


def _clean(text: str) -> str:
    return " ".join(html.unescape(text).split())


def parse_html(source: str) -> ParsedDoc:
    reader = _Reader()
    reader.feed(source)
    reader.close()
    reader.flush()
    return ParsedDoc(reader.blocks, None, [])


def read(path: Path) -> ParsedDoc:
    from ai.rag.parse_text import decode

    return parse_html(decode(path.read_bytes()))
