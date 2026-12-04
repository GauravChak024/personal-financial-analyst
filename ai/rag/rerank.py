"""Scores how well each passage answers the question. Slower than vectors but a better judge, so it only sees the best few."""

from __future__ import annotations

import math
from collections.abc import Callable
from urllib.parse import urlparse

import httpx

from ai.errors import WorkerError
from ai.rag.config import rerank_url
from ai.rag.embed import PASSAGE_MAX_CHARS

TIMEOUT_S = 60
Reranker = Callable[[str, list[str]], list[float]]


def sigmoid(x: float) -> float:
    return 1 / (1 + math.exp(-x)) if x >= 0 else math.exp(x) / (1 + math.exp(x))


def server_rerank(query: str, docs: list[str]) -> list[float]:
    """One score per doc, in the docs' order."""
    if not docs:
        return []
    url = rerank_url()
    if urlparse(url).hostname not in ("127.0.0.1", "localhost", "::1"):
        raise WorkerError("rerank_unavailable", "the reranker must be local")
    body = {"model": "rerank", "query": query, "documents": [d[:PASSAGE_MAX_CHARS] for d in docs],
            "top_n": len(docs)}
    try:
        r = httpx.post(url + "/rerank", json=body, timeout=TIMEOUT_S)
        r.raise_for_status()
        results = r.json()["results"]
    except (httpx.HTTPError, KeyError, ValueError):
        raise WorkerError("rerank_unavailable", "the reranker is not answering; start it and retry") from None
    scores = [0.0] * len(docs)
    for item in results:
        scores[int(item["index"])] = sigmoid(float(item["relevance_score"]))
    return scores
