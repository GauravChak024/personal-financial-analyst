"""Reads plain text and Markdown into headings, text and tables."""

from __future__ import annotations

import re
from pathlib import Path

from ai.rag.types import Block, ParsedDoc

MD_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
KEYWORD_HEADING = re.compile(r"^(section|chapter|part|schedule|article|clause|annexure)\s+[\dIVXLC]+\b", re.I)
TOP_KEYWORDS = ("chapter", "part", "schedule", "annexure")  # level 1; section / article / clause sit below
NUMBERED_HEADING = re.compile(r"^(\d+(?:\.\d+)*)\.?\s+[A-Z][^.]{0,70}$")
LIST_ITEM = re.compile(r"^\s*([-*•]|\d+[.)]|\([a-z0-9ivx]{1,4}\))\s+", re.I)
TABLE_RULE = re.compile(r"^\|?\s*:?-{3,}")
QA_LINE = re.compile(r"^(Q\s*\d*\s*[.:)\-]|A\s*\d*\s*[.:)\-]|Ans(wer)?\s*[.:]|Question\s*\d*\s*[.:])\s*", re.I)


def decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


def parse_text(source: str) -> ParsedDoc:
    blocks: list[Block] = []
    para: list[str] = []
    table: list[str] = []

    def flush_para() -> None:
        if para:
            blocks.append(Block("text", " ".join(s.strip() for s in para)))
            para.clear()

    def flush_table() -> None:
        if table:
            caption = None
            if blocks and blocks[-1].kind == "text" and blocks[-1].text.lower().startswith("table"):
                caption = blocks.pop().text
            rows = [" | ".join(c.strip() for c in ln.strip().strip("|").split("|")) for ln in table
                    if not TABLE_RULE.match(ln.strip())]
            text = "\n".join(rows)
            blocks.append(Block("table", f"{caption}\n{text}" if caption else text))
            table.clear()

    for raw in source.splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        if stripped.startswith("|"):
            flush_para()
            table.append(stripped)
            continue
        flush_table()
        if not stripped:
            flush_para()
            continue
        level = heading_level(stripped)
        if level:
            flush_para()
            m = MD_HEADING.match(stripped)
            blocks.append(Block("heading", m.group(2) if m else stripped, None, level))
        elif LIST_ITEM.match(line) or QA_LINE.match(stripped):
            flush_para()
            para.append(stripped)
        else:
            para.append(stripped)
    flush_para()
    flush_table()
    return ParsedDoc(blocks, None, [])


def heading_level(line: str) -> int:
    """0 when the line is not a heading."""
    m = MD_HEADING.match(line)
    if m:
        return len(m.group(1))
    if KEYWORD_HEADING.match(line) and len(line) <= 80:
        return 1 if line.lower().startswith(TOP_KEYWORDS) else 2
    m = NUMBERED_HEADING.match(line)
    if m:
        return m.group(1).count(".") + 1
    return 0


def read(path: Path) -> ParsedDoc:
    return parse_text(decode(path.read_bytes()))
