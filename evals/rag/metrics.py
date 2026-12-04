"""The retrieval eval's arithmetic: hit rank, MRR, and the score below which a question counts as "not found".

The threshold sits in the widest gap between answerable and unanswerable scores. Ties go to fewer wrong refusals, because
the model can still say "not found" itself, but a refused question is lost.
"""

from __future__ import annotations

import math
from dataclasses import dataclass


def hit_rank(results: list[dict], doc_id: int, sections: tuple[str, ...]) -> int | None:
    for i, r in enumerate(results, start=1):
        last = (r.get("section_path") or "").split(" > ")[-1]
        if r.get("document_id") == doc_id and last.startswith(sections):
            return i
    return None


def hit_at(ranks: list[int | None], k: int) -> float:
    return sum(1 for r in ranks if r is not None and r <= k) / max(len(ranks), 1)


def mrr(ranks: list[int | None]) -> float:
    return sum(1 / r for r in ranks if r is not None) / max(len(ranks), 1)


@dataclass
class NotFound:
    threshold: float
    precision: float
    recall: float
    false_refusals: float  # answerable questions refused
    balanced_accuracy: float


def not_found_at(threshold: float, answerable: list[float], unanswerable: list[float]) -> NotFound:
    refused_u = sum(1 for s in unanswerable if s < threshold)
    refused_a = sum(1 for s in answerable if s < threshold)
    refused = refused_u + refused_a
    precision = refused_u / refused if refused else 1.0
    recall = refused_u / max(len(unanswerable), 1)
    false_refusals = refused_a / max(len(answerable), 1)
    return NotFound(threshold, precision, recall, false_refusals, (recall + 1 - false_refusals) / 2)


def not_found_flags(answerable_found: list[bool], unanswerable_found: list[bool], threshold: float) -> NotFound:
    """The same metrics from found/not-found decisions already made (a pipeline with its own rules)."""
    refused_u = sum(1 for f in unanswerable_found if not f)
    refused_a = sum(1 for f in answerable_found if not f)
    refused = refused_u + refused_a
    recall = refused_u / max(len(unanswerable_found), 1)
    false_refusals = refused_a / max(len(answerable_found), 1)
    return NotFound(threshold, refused_u / refused if refused else 1.0, recall, false_refusals,
                    (recall + 1 - false_refusals) / 2)


def choose_threshold(answerable: list[float], unanswerable: list[float]) -> NotFound:
    scores = sorted({min(max(x, 1e-6), 1 - 1e-6) for x in answerable + unanswerable})
    best: tuple[float, float, float] | None = None  # (balanced accuracy, -false refusals, gap width in log-odds)
    chosen: NotFound | None = None
    for lo, hi in zip(scores, scores[1:]):
        t = round(_sigmoid((_logit(lo) + _logit(hi)) / 2), 4)
        nf = not_found_at(t, answerable, unanswerable)
        key = (round(nf.balanced_accuracy, 9), -nf.false_refusals, _logit(hi) - _logit(lo))
        if best is None or key > best:
            best, chosen = key, nf
    return chosen or not_found_at(0.5, answerable, unanswerable)


def _logit(p: float) -> float:
    return math.log(p / (1 - p))


def _sigmoid(x: float) -> float:
    return 1 / (1 + math.exp(-x))


def percentile(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    i = min(len(s) - 1, max(0, round(q * (len(s) - 1))))
    return s[i]
