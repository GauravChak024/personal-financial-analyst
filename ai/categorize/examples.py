"""Finds the 5 past fixes most like a transaction, as examples for the LLM.

The same merchant comes first, then similarity: by similarity alone, SWIGGY food orders outranked SWIGGY INSTAMART
groceries and the LLM copied the wrong ones.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import faiss
import numpy as np

from ai import embeddings
from ai.categorize import store
from ai.categorize.features import clean_narration, merchant_key
from ai.categorize.schemas import Label, Txn

K = 5


@dataclass
class Example:
    id: int
    category_id: int
    narration: str
    amount_paise: int
    account_type: str
    merchant: str = ""  # features.merchant_key


def text(t: Txn) -> str:
    direction = "money out" if t.amount_paise < 0 else "money in"
    parts = [clean_narration(t.narration), t.counterparty or "", t.channel or "", direction, t.account_type]
    return " | ".join(p for p in parts if p)


def rebuild(labels: list[Label], embedder: embeddings.Embedder | None = None) -> int:
    """Replace the index with all labels. Returns how many examples it holds."""
    embedder = embedder or embeddings.embed  # looked up per call so tests can patch it
    examples = [Example(t.id, t.category_id, t.narration, t.amount_paise, t.account_type, merchant_key(t))
                for t in labels]
    with store.LOCK:
        if not examples:
            for name in ("index.faiss", "examples.json"):
                (store.examples_dir() / name).unlink(missing_ok=True)
            return 0
        vecs = np.ascontiguousarray(embedder([text(t) for t in labels]), dtype=np.float32)
        index = faiss.IndexFlatIP(vecs.shape[1])
        index.add(vecs)  # type: ignore[call-arg]
        store.write_bytes(store.examples_dir() / "index.faiss", faiss.serialize_index(index).tobytes())
        store.write_json(store.examples_dir() / "examples.json", [asdict(e) for e in examples])
    return len(examples)


def count() -> int:
    return len(store.read_json(store.examples_dir() / "examples.json", []) or [])


def nearest(txns: list[Txn], k: int = K, embedder: embeddings.Embedder | None = None
            ) -> list[list[tuple[Example, float]]]:
    """For each transaction, up to k labelled examples by cosine similarity (never the transaction itself)."""
    embedder = embedder or embeddings.embed
    with store.LOCK:
        raw = store.read_json(store.examples_dir() / "examples.json", []) or []
        path = store.examples_dir() / "index.faiss"
        if not raw or not path.exists() or not txns:
            return [[] for _ in txns]
        index = faiss.deserialize_index(np.frombuffer(path.read_bytes(), dtype=np.uint8))
    examples = [Example(**e) for e in raw]
    q = np.ascontiguousarray(embedder([text(t) for t in txns]), dtype=np.float32)
    scores, ids = index.search(q, min(4 * k + 1, len(examples)))  # type: ignore[call-arg]
    out = []
    for t, row_ids, row_scores in zip(txns, ids, scores):
        key = merchant_key(t)
        hits = [(examples[i], float(s)) for i, s in zip(row_ids, row_scores) if i >= 0 and examples[i].id != t.id]
        hits.sort(key=lambda h: (h[0].merchant != key, -h[1]))  # same payee first, then by similarity
        out.append(hits[:k])
    return out
