"""Splits a document by its structure: sections go to the model, smaller pieces of them are searched.

Tables and FAQ answers are never cut. Every piece is indexed with its title and section path, so "the limit is ₹1.5
lakh" still says which limit. A document without headings is split at sentence ends.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from ai.rag import tokens
from ai.rag.sections import Section, build_sections
from ai.rag.split import split_sentences
from ai.rag.types import Block, ParsedDoc

PARENT_MAX = 1500
CHILD_MAX = 500
CHILD_TARGET = 400  # fallback splitter size
OVERLAP = 50  # fallback overlap, ~12% of CHILD_TARGET
PATH_SEP = " > "


@dataclass
class Child:
    text: str
    page: int | None
    tokens: int


@dataclass
class Parent:
    section_path: tuple[str, ...]
    text: str
    page: int | None
    tokens: int
    children: list[Child] = field(default_factory=list)

    @property
    def path_text(self) -> str:
        return PATH_SEP.join(self.section_path)


@dataclass
class Unit:  # an unbreakable piece: one block, or one sentence-split piece of a long paragraph
    text: str
    page: int | None
    tokens: int


def header(title: str, section_path: str, tax_year: str | None) -> str:
    return " | ".join(p for p in (title, section_path, tax_year) if p) + "\n"


def chunk_document(doc: ParsedDoc) -> list[Parent]:
    sections = build_sections(doc.blocks)
    if not any(s.path for s in sections):
        return fallback(doc.blocks)
    return [p for s in sections for p in section_parents(s)]


def section_parents(s: Section) -> list[Parent]:
    units = [u for b in s.blocks for u in _units(b)]
    head = s.heading
    budget = PARENT_MAX - tokens.count(head)
    parents = []
    for group in pack(units, budget):
        body = "\n\n".join(u.text for u in group)
        text = f"{head}\n{body}" if head else body
        children = [_child(g) for g in pack(group, CHILD_MAX)]
        parents.append(Parent(s.path, text, group[0].page if group[0].page is not None else s.page,
                              tokens.count(text), children))
    return parents


def fallback(blocks: list[Block]) -> list[Parent]:
    units = [u for b in blocks for u in _units(b, PARENT_MAX)]
    parents = []
    for group in pack(units, PARENT_MAX):
        text = "\n\n".join(u.text for u in group)
        children = [Child(piece, _page_of(piece, group), tokens.count(piece)) for piece in split_sentences(text, CHILD_TARGET, OVERLAP)]
        parents.append(Parent((), text, group[0].page, tokens.count(text), children))
    return parents


def pack(units: list[Unit], limit: int) -> list[list[Unit]]:
    """Greedy: consecutive units while the total stays within `limit`; a unit larger than `limit` stands alone."""
    groups: list[list[Unit]] = []
    size = 0
    for u in units:
        if groups and size + u.tokens <= limit:
            groups[-1].append(u)
            size += u.tokens
        else:
            groups.append([u])
            size = u.tokens
    return groups


def _units(b: Block, limit: int = CHILD_MAX) -> list[Unit]:
    n = tokens.count(b.text)
    if b.kind == "table" or n <= limit:
        return [Unit(b.text, b.page, n)]
    return [Unit(t, b.page, tokens.count(t)) for t in split_sentences(b.text, min(limit, CHILD_TARGET))]


def _child(group: list[Unit]) -> Child:
    text = "\n\n".join(u.text for u in group)
    return Child(text, group[0].page, tokens.count(text))


def _page_of(piece: str, group: list[Unit]) -> int | None:
    start = piece[:40]
    return next((u.page for u in group if start in u.text), group[0].page)
