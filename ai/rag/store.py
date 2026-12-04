"""The index's SQLite file: documents, sections, searchable pieces. It can always be rebuilt from the files."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from ai import config
from ai.rag.chunk import Parent, header

LOCK = threading.RLock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS documents (
  document_id PRIMARY KEY, title TEXT, collection TEXT, doc_type TEXT, tax_year TEXT, source_url TEXT,
  content_hash TEXT, embed_model TEXT, pages INTEGER, tokens INTEGER, parents INTEGER, chunks INTEGER,
  indexed_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS parents (
  id INTEGER PRIMARY KEY, document_id NOT NULL, ord INTEGER NOT NULL, section_path TEXT NOT NULL, page INTEGER,
  text TEXT NOT NULL, tokens INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY, document_id NOT NULL, parent_id INTEGER NOT NULL, ord INTEGER NOT NULL,
  section_path TEXT NOT NULL, page INTEGER, header TEXT NOT NULL, text TEXT NOT NULL, tokens INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS parents_doc ON parents(document_id);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(document_id);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(body, tokenize='porter unicode61 remove_diacritics 2');
"""


@dataclass
class DocMeta:
    document_id: int | str
    title: str
    collection: str
    doc_type: str
    tax_year: str | None
    source_url: str | None
    content_hash: str
    embed_model: str
    pages: int | None


@dataclass
class Hit:
    """One chunk with its document and parent, as retrieval returns it."""
    chunk_id: int
    document_id: int | str
    title: str
    collection: str
    doc_type: str
    tax_year: str | None
    section_path: str
    page: int | None
    snippet: str  # the child chunk
    embed_text: str  # header + child: what was embedded and what the reranker reads
    parent_id: int
    parent_text: str


def base() -> Path:
    return config.data_dir("PFA_RAG_DIR", "rag")


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(base() / "rag.db", timeout=30, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")  # searches keep reading while an ingest writes
    db.executescript(SCHEMA)
    return db


@contextmanager
def session() -> Iterator[sqlite3.Connection]:
    """A connection that commits on success, rolls back on error and always closes."""
    db = connect()
    try:
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def delete_document(db: sqlite3.Connection, document_id: int | str) -> list[int]:
    """Removes a document's rows (no commit); returns the removed chunk ids (their vectors go too). The id matches
    as text, so "12" from a URL path finds the integer 12 Node sent at ingest."""
    key = str(document_id)
    ids = [r[0] for r in db.execute("SELECT id FROM chunks WHERE CAST(document_id AS TEXT) = ?", (key,))]
    for start in range(0, len(ids), 500):
        part = ids[start:start + 500]
        db.execute(f"DELETE FROM chunks_fts WHERE rowid IN ({','.join('?' * len(part))})", part)
    for table in ("chunks", "parents", "documents"):
        db.execute(f"DELETE FROM {table} WHERE CAST(document_id AS TEXT) = ?", (key,))
    return ids


def insert_document(db: sqlite3.Connection, meta: DocMeta, parents: list[Parent]) -> list[int]:
    """Inserts a document's parents and chunks (no commit); returns the chunk ids in order (parents, then children),
    the same order as the texts ingest embedded."""
    out: list[int] = []
    n_chunks = 0
    for p_ord, p in enumerate(parents):
        cur = db.execute("INSERT INTO parents (document_id, ord, section_path, page, text, tokens) VALUES (?,?,?,?,?,?)",
                         (meta.document_id, p_ord, p.path_text, p.page, p.text, p.tokens))
        parent_id = cur.lastrowid
        head = header(meta.title, p.path_text, meta.tax_year)
        for c in p.children:
            cur = db.execute("INSERT INTO chunks (document_id, parent_id, ord, section_path, page, header, text, tokens)"
                             " VALUES (?,?,?,?,?,?,?,?)",
                             (meta.document_id, parent_id, n_chunks, p.path_text, c.page, head, c.text, c.tokens))
            chunk_id = int(cur.lastrowid or 0)
            db.execute("INSERT INTO chunks_fts (rowid, body) VALUES (?, ?)", (chunk_id, head + c.text))
            out.append(chunk_id)
            n_chunks += 1
    db.execute("INSERT INTO documents (document_id, title, collection, doc_type, tax_year, source_url, content_hash,"
               " embed_model, pages, tokens, parents, chunks) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
               (meta.document_id, meta.title, meta.collection, meta.doc_type, meta.tax_year, meta.source_url,
                meta.content_hash, meta.embed_model, meta.pages, sum(p.tokens for p in parents), len(parents),
                n_chunks))
    return out


def hits(db: sqlite3.Connection, chunk_ids: list[int]) -> dict[int, Hit]:
    if not chunk_ids:
        return {}
    marks = ",".join("?" * len(chunk_ids))
    rows = db.execute(
        "SELECT c.id, c.document_id, d.title, d.collection, d.doc_type, d.tax_year, c.section_path, c.page, c.text,"
        f" c.header, c.parent_id, p.text AS parent_text FROM chunks c JOIN documents d USING (document_id)"
        f" JOIN parents p ON p.id = c.parent_id WHERE c.id IN ({marks})", chunk_ids)
    return {r["id"]: Hit(r["id"], r["document_id"], r["title"], r["collection"], r["doc_type"], r["tax_year"],
                         r["section_path"], r["page"], r["text"], r["header"] + r["text"], r["parent_id"],
                         r["parent_text"]) for r in rows}


def document_text(db: sqlite3.Connection, document_id: int | str) -> tuple[str, int]:
    """The whole document as its parents in order (each starts with its heading), and its token count."""
    rows = db.execute("SELECT text, tokens FROM parents WHERE CAST(document_id AS TEXT) = ? ORDER BY ord",
                      (str(document_id),)).fetchall()
    return "\n\n".join(r["text"] for r in rows), sum(r["tokens"] for r in rows)



def counts(db: sqlite3.Connection) -> tuple[int, int]:
    docs = db.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
    chunks = db.execute("SELECT COUNT(*) FROM chunks").fetchone()[0]
    return int(docs), int(chunks)
