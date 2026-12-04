"""The shape every parser returns: headings, text and tables in reading order."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

BlockKind = Literal["heading", "text", "table"]


@dataclass
class Block:
    kind: BlockKind
    text: str
    page: int | None = None
    level: int = 0  # headings only


@dataclass
class ParsedDoc:
    blocks: list[Block]
    pages: int | None = None  # PDFs only
    warnings: list[str] = field(default_factory=list)

    @property
    def text(self) -> str:
        return "\n\n".join(b.text for b in self.blocks)
