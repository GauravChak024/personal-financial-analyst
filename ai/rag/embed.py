"""Vectors for questions and passages. Questions carry an instruction, as the embedding model's authors advise."""

from __future__ import annotations

from collections.abc import Callable

import numpy as np

from ai import embeddings
from ai.errors import WorkerError

QUERY_TASK = "Given a question about personal financial documents or Indian tax rules, retrieve passages that answer it"
PASSAGE_MAX_CHARS = 6000  # ~1,500 tokens even for number-heavy text; the server allows 4,096 per input

Embedder = Callable[[list[str]], np.ndarray]


def query_text(q: str) -> str:
    return f"Instruct: {QUERY_TASK}\nQuery: {q}"


def server_embed(texts: list[str]) -> np.ndarray:
    try:
        return embeddings.embed(texts)
    except WorkerError as e:
        raise WorkerError("embed_unavailable", "the embedding server is not answering; start it and retry") from e


def server_embed_uncached(texts: list[str]) -> np.ndarray:
    """Straight to the server, skipping the cache: for latency measurements only."""
    try:
        return np.stack(embeddings.embed_uncached(texts))
    except WorkerError as e:
        raise WorkerError("embed_unavailable", "the embedding server is not answering; start it and retry") from e


def passages(texts: list[str], embedder: Embedder | None = None) -> np.ndarray:
    return (embedder or server_embed)([t[:PASSAGE_MAX_CHARS] for t in texts])


def query(q: str, embedder: Embedder | None = None) -> np.ndarray:
    return (embedder or server_embed)([query_text(q)])[0]


def model_name() -> str:
    return embeddings.model_name()
