"""Limits a search to some documents: collection, year, type or ids. A year also keeps documents without one."""

from __future__ import annotations

import sqlite3

from ai.rag.schemas import Filters


def where(f: Filters) -> tuple[str, list]:
    """SQL condition over `documents d` and its parameters ("1" when there is no filter)."""
    parts: list[str] = []
    params: list = []
    if f.collections:
        parts.append(f"d.collection IN ({','.join('?' * len(f.collections))})")
        params += f.collections
    if f.doc_types:
        parts.append(f"d.doc_type IN ({','.join('?' * len(f.doc_types))})")
        params += f.doc_types
    if f.tax_year:
        parts.append("(d.tax_year = ? OR d.tax_year IS NULL)")
        params.append(f.tax_year)
    if f.document_ids:
        parts.append(f"CAST(d.document_id AS TEXT) IN ({','.join('?' * len(f.document_ids))})")
        params += [str(i) for i in f.document_ids]
    if f.exclude_document_ids:
        parts.append(f"CAST(d.document_id AS TEXT) NOT IN ({','.join('?' * len(f.exclude_document_ids))})")
        params += [str(i) for i in f.exclude_document_ids]
    return (" AND ".join(parts) or "1"), params


def allowed_chunk_ids(db: sqlite3.Connection, f: Filters) -> list[int] | None:
    """None when nothing is filtered (search everything)."""
    if f.empty():
        return None
    cond, params = where(f)
    return [r[0] for r in db.execute(f"SELECT c.id FROM chunks c JOIN documents d USING (document_id) WHERE {cond}",
                                     params)]


def matching_documents(db: sqlite3.Connection, f: Filters) -> list[sqlite3.Row]:
    cond, params = where(f)
    return db.execute(f"SELECT * FROM documents d WHERE {cond}", params).fetchall()
