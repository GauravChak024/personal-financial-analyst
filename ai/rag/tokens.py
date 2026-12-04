"""Token counts, estimated at 4 characters each. Chunk sizes are targets, so an estimate is enough and needs no model."""

from __future__ import annotations

CHARS_PER_TOKEN = 4


def for_chars(n: int) -> int:
    return (n + CHARS_PER_TOKEN - 1) // CHARS_PER_TOKEN


def count(text: str) -> int:
    return for_chars(len(text))
