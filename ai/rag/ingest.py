"""Indexes a document, or removes one. Indexing it again replaces it."""

from __future__ import annotations

import hashlib
import time
from pathlib import Path

from ai.rag import embed, store, vectors
from ai.rag.chunk import chunk_document, header
from ai.rag.embed import Embedder
from ai.rag.parse import parse_file
from ai.rag.schemas import IngestRequest


def ingest(req: IngestRequest, embedder: Embedder | None = None, model: str | None = None) -> dict:
    t0 = time.perf_counter()
    doc = parse_file(req.path)
    content_hash = hashlib.sha256(Path(req.path).read_bytes()).hexdigest()
    parents = chunk_document(doc)
    title = req.title or Path(req.path).stem
    meta = store.DocMeta(req.document_id, title, req.collection, req.doc_type, req.tax_year, req.source_url,
                         content_hash, model or embed.model_name(), doc.pages)
    texts = [header(title, p.path_text, req.tax_year) + c.text for p in parents for c in p.children]
    vecs = embed.passages(texts, embedder)
    warnings = list(doc.warnings)
    with store.LOCK, store.session() as db:
        removed = store.delete_document(db, req.document_id)
        ids = store.insert_document(db, meta, parents)
        warnings += vectors.replace(removed, ids, vecs)
    return {"document_id": req.document_id, "chunks": len(ids), "parents": len(parents),
            "tokens": sum(p.tokens for p in parents), "pages": doc.pages, "embed_model": meta.embed_model,
            "content_hash": content_hash, "ms": round((time.perf_counter() - t0) * 1000), "warnings": warnings}


def delete(document_id: int | str) -> dict:
    with store.LOCK, store.session() as db:
        removed = store.delete_document(db, document_id)
        if removed:
            vectors.replace(removed, [])
    return {"removed_chunks": len(removed)}


def status(model: str | None = None) -> dict:
    with store.session() as db:
        documents, chunks = store.counts(db)
    db_bytes = (store.base() / "rag.db").stat().st_size
    return {"embed_model": model or embed.model_name(), "documents": documents, "chunks": chunks,
            "index_bytes": db_bytes + vectors.size_bytes()}

