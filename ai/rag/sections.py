"""Groups a document's blocks into sections by its headings. In an FAQ, each question with its answer is a section."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from ai.rag.types import Block

QUESTION = re.compile(r"^(Q\s*\d*\s*[.:)\-]|Question\s*\d*\s*[.:])", re.I)
FAQ_MIN_QUESTIONS = 3
QUESTION_MAX_CHARS = 250
QUESTION_LEVEL = 1_000  # deeper than any heading: a question nests under the current heading


@dataclass
class Section:
    path: tuple[str, ...]
    page: int | None
    blocks: list[Block] = field(default_factory=list)  # text and table blocks only

    @property
    def heading(self) -> str:
        return self.path[-1] if self.path else ""


def is_question(b: Block) -> bool:
    text = b.text.strip()
    return b.kind == "text" and (bool(QUESTION.match(text)) or (len(text) <= QUESTION_MAX_CHARS and text.endswith("?")))


def build_sections(blocks: list[Block]) -> list[Section]:
    """Sections with content, in document order. Text before the first heading forms a section with an empty path."""
    faq = sum(1 for b in blocks if is_question(b)) >= FAQ_MIN_QUESTIONS
    stack: list[tuple[int, str]] = []
    sections = [Section((), blocks[0].page if blocks else None)]
    for b in blocks:
        question = faq and is_question(b)
        level = b.level if b.kind == "heading" else QUESTION_LEVEL if question else None
        if level is None:
            sections[-1].blocks.append(b)
            continue
        title, rest = split_question(b.text) if question else (b.text.strip(), "")
        while stack and stack[-1][0] >= level:
            stack.pop()
        stack.append((level, title))
        sections.append(Section(tuple(t for _, t in stack), b.page))
        if rest:
            sections[-1].blocks.append(Block("text", rest, b.page))
    return [s for s in sections if s.blocks]


def split_question(text: str) -> tuple[str, str]:
    """("Q2. Is rent deductible?", "Yes, under 80GG …") from one block; no "?" → the whole block is the question."""
    text = text.strip()
    i = text.find("?")
    if i < 0 or i == len(text) - 1:
        return text, ""
    return text[:i + 1], text[i + 1:].strip()
