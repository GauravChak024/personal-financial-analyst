"""Test doubles for the knowledge base."""

from __future__ import annotations

import hashlib
import re

import numpy as np

DIM = 256
FAKE_MODEL = "fake-embed"


def _words(text: str) -> list[str]:
    text = text.split("Query:", 1)[-1]  # drop the query instruction
    return [w for w in re.findall(r"[a-z0-9]+", text.lower()) if len(w) > 2]


def fake_embed(texts: list[str]) -> np.ndarray:
    out = np.zeros((len(texts), DIM), dtype=np.float32)
    for i, t in enumerate(texts):
        for w in _words(t):
            out[i, int(hashlib.md5(w.encode()).hexdigest(), 16) % DIM] += 1.0
        n = np.linalg.norm(out[i])
        if n:
            out[i] /= n
    return out


def fake_rerank(query: str, docs: list[str]) -> list[float]:
    """Share of the query's words found in each document (0–1)."""
    q = set(_words(query))
    return [len(q & set(_words(d))) / max(len(q), 1) for d in docs]
