"""POST /retrieve: the whole search, one step after another.

    filter → keywords + vectors → fuse → rerank → "found" if good enough → return whole sections

Reranking is skipped when both searches clearly agree. One small document is returned whole instead.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Literal

from ai.rag import embed, keyword, store, vectors
from ai.rag.config import Settings, settings
from ai.rag.embed import Embedder
from ai.rag.filters import allowed_chunk_ids, matching_documents
from ai.rag.fusion import rrf
from ai.rag.rerank import Reranker, server_rerank
from ai.rag.rewrite import Rewriter, llm_rewrite
from ai.rag.schemas import Filters, RetrieveRequest

Mode = Literal["naive", "hybrid", "hybrid_rerank"]


@dataclass
class Candidate:
    hit: store.Hit
    rrf_score: float | None
    rerank_score: float | None = None


class Clock:
    def __init__(self) -> None:
        self.timings: dict[str, float] = {}
        self._last = time.perf_counter()

    def lap(self, stage: str) -> None:
        now = time.perf_counter()
        self.timings[stage] = round((now - self._last) * 1000, 1)
        self._last = now


def retrieve(req: RetrieveRequest, *, embedder: Embedder | None = None, reranker: Reranker | None = None,
             rewriter: Rewriter | None = None, cfg: Settings | None = None, mode: Mode = "hybrid_rerank") -> dict:
    cfg = cfg or settings()
    t0 = time.perf_counter()
    out = run(req.query, req.filters, req.k, cfg, mode, embedder, reranker)
    if req.rewrite and not out["found"] and mode == "hybrid_rerank":
        better = (rewriter or llm_rewrite)(req.query)
        if better:
            first = out["timings_ms"]["total"]
            out = run(better, req.filters, req.k, cfg, mode, embedder, reranker)
            out["rewritten_query"] = better
            out["timings_ms"]["first_pass"] = first
    out["timings_ms"]["total"] = round((time.perf_counter() - t0) * 1000, 1)
    return out


def run(query: str, filters: Filters, k: int, cfg: Settings, mode: Mode, embedder: Embedder | None,
        reranker: Reranker | None) -> dict:
    clock = Clock()
    t0 = time.perf_counter()
    with store.session() as db:
        allowed = allowed_chunk_ids(db, filters)
        whole = whole_document(db, filters, cfg)
        clock.lap("filter")
        bm25_ids = [] if mode == "naive" else keyword.search(db, query, cfg.candidates, allowed)
        clock.lap("bm25")
        qvec = embed.query(query, embedder)
        clock.lap("embed")
        vec = vectors.search(qvec, cfg.candidates, allowed)
        vec_ids = [i for i, _ in vec]
        clock.lap("vector")
        fused = rrf([bm25_ids, vec_ids], cfg.rrf_k)[:cfg.candidates]
        rows = store.hits(db, [i for i, _ in fused])
        candidates = [Candidate(rows[i], None if mode == "naive" else s) for i, s in fused if i in rows]
        clock.lap("fusion")
    top_cosine = round(vec[0][1], 4) if vec else None
    agree = bool(bm25_ids and vec_ids and bm25_ids[0] == vec_ids[0])
    skip = (mode == "hybrid_rerank" and cfg.rerank_when == "ambiguous" and agree and top_cosine is not None
            and top_cosine >= cfg.skip_rerank_cosine)
    reranked = mode == "hybrid_rerank" and bool(candidates) and not skip
    if reranked:
        candidates = candidates[:cfg.rerank_top]
        scores = (reranker or server_rerank)(query, [c.hit.embed_text[:cfg.rerank_max_chars] for c in candidates])
        for c, s in zip(candidates, scores):
            c.rerank_score = round(float(s), 4)
        candidates.sort(key=lambda c: -(c.rerank_score or 0.0))
    clock.lap("rerank")
    best = candidates[0].rerank_score if reranked else None
    if skip:
        found = True  # both retrievers agree on a close match: confident without the cross-encoder
    elif mode == "hybrid_rerank":
        found = (best is not None and best >= cfg.threshold) or whole is not None
    else:
        found = bool(candidates)  # ablation modes: no judge (the eval thresholds best_vector_score itself)
    results = [_result(c) for c in expand(candidates, k)]
    clock.lap("expand")
    clock.timings["total"] = round((time.perf_counter() - t0) * 1000, 1)
    out: dict = {"found": found, "best_score": best, "threshold": cfg.threshold, "results": results,
                 "signals": {"best_vector_score": top_cosine, "retrievers_agree": agree, "reranked": reranked},
                 "timings_ms": clock.timings}
    if whole is not None:
        out["whole_document"] = whole
    return out


def expand(candidates: list[Candidate], k: int) -> list[Candidate]:
    """Parent expansion with dedupe: the best-ranked child of each parent section, up to k sections."""
    seen: set[int] = set()
    out: list[Candidate] = []
    for c in candidates:
        if c.hit.parent_id in seen:
            continue
        seen.add(c.hit.parent_id)
        out.append(c)
        if len(out) == k:
            break
    return out


def whole_document(db, filters: Filters, cfg: Settings) -> dict | None:
    """The whole text, when the filter picks one short document."""
    if filters.empty():
        return None
    docs = matching_documents(db, filters)
    if len(docs) != 1 or (docs[0]["tokens"] or 0) >= cfg.whole_document_tokens:
        return None
    d = docs[0]
    text, tokens = store.document_text(db, d["document_id"])
    return {"document_id": d["document_id"], "title": d["title"], "collection": d["collection"],
            "doc_type": d["doc_type"], "tax_year": d["tax_year"], "pages": d["pages"], "tokens": tokens, "text": text}


def _result(c: Candidate) -> dict:
    h = c.hit
    return {"document_id": h.document_id, "title": h.title, "collection": h.collection, "doc_type": h.doc_type,
            "tax_year": h.tax_year, "section_path": h.section_path, "page": h.page, "chunk_id": h.chunk_id,
            "text": h.parent_text, "snippet": h.snippet,
            "rrf_score": round(c.rrf_score, 5) if c.rrf_score is not None else None,
            "rerank_score": c.rerank_score}
