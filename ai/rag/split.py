"""Splits a long text into pieces at sentence ends."""

from __future__ import annotations

import re

from ai.rag import tokens

_SENTENCE_END = re.compile(r"(?<=[.!?;])\s+|\n+")


def split_sentences(text: str, size: int, overlap: int = 0) -> list[str]:
    """Pieces of at most `size` tokens. Each starts with the last `overlap` tokens' worth of whole sentences from the
    piece before, so a fact on a boundary is in both."""
    spans = _sentences(text, size)
    pieces: list[str] = []
    first = 0
    while first < len(spans):
        last = first
        while last + 1 < len(spans) and _tokens(spans, first, last + 1) <= size:
            last += 1
        pieces.append(text[spans[first][0]:spans[last][1]].strip())
        if last + 1 == len(spans):
            break
        back = last + 1
        while back - 1 > first and _tokens(spans, back - 1, last) <= overlap:
            back -= 1
        first = back
    return [p for p in pieces if p]


def _tokens(spans: list[tuple[int, int]], a: int, b: int) -> int:
    return tokens.for_chars(spans[b][1] - spans[a][0])


def _sentences(text: str, size: int) -> list[tuple[int, int]]:
    """(start, end) of every sentence; one longer than `size` is cut between words."""
    spans: list[tuple[int, int]] = []
    start = 0
    for end in [*(m.end() for m in _SENTENCE_END.finditer(text)), len(text)]:
        while tokens.for_chars(end - start) > size:
            limit = start + size * tokens.CHARS_PER_TOKEN
            cut = text.rfind(" ", start + 1, limit)
            cut = cut + 1 if cut > 0 else limit
            spans.append((start, cut))
            start = cut
        if end > start:
            spans.append((start, end))
        start = end
    return spans
