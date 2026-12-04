"""Merges the keyword and vector rankings (reciprocal rank fusion). Only the ranks count, so the two scores never have to
be put on one scale.
"""

from __future__ import annotations


def rrf(rankings: list[list[int]], k: int = 60) -> list[tuple[int, float]]:
    """(id, fused score) best first; ties keep first-seen order."""
    scores: dict[int, float] = {}
    for ranking in rankings:
        for rank, item in enumerate(ranking, start=1):
            scores[item] = scores.get(item, 0.0) + 1.0 / (k + rank)
    return sorted(scores.items(), key=lambda kv: -kv[1])
