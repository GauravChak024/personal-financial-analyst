"""Keyword search (BM25). Finds what vectors blur: section numbers, clause ids, policy numbers."""

from __future__ import annotations

import re
import sqlite3

STOP = set("""a an and are as at be by can do does for from has have how i if in is it its me my of on or our should
the their there this to was what when where which who why will with you your""".split())


def fts_query(text: str) -> str:
    terms = [t for t in re.findall(r"[\w.]+", text.lower()) if t not in STOP]
    terms = [t.strip(".") for t in terms if t.strip(".")]
    return " OR ".join(f'"{t}"' for t in dict.fromkeys(terms))


def search(db: sqlite3.Connection, text: str, limit: int, allowed: list[int] | None) -> list[int]:
    """Chunk ids, best first. `allowed` (from the metadata filter) restricts the result; None = everything."""
    q = fts_query(text)
    if not q or allowed == []:
        return []
    sql = "SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?"
    params: list = [q]
    if allowed is not None:
        sql += f" AND rowid IN ({','.join('?' * len(allowed))})"
        params += allowed
    sql += " ORDER BY bm25(chunks_fts) LIMIT ?"
    return [r[0] for r in db.execute(sql, params + [limit])]
