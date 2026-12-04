"""The knowledge-base index."""

from __future__ import annotations

import numpy as np
import pytest
from fastapi.testclient import TestClient

from ai.errors import WorkerError
from ai.rag import embed, ingest, keyword, store, vectors
from ai.rag.schemas import IngestRequest
from ai.tests.rag_fakes import FAKE_MODEL, fake_embed

REAL_SERVER_EMBED = embed.server_embed  # before any fixture swaps it

RENT = """# Rent Agreement
## 1 Parties
The landlord Asha Rao lets the flat to the tenant.
## 2 Rent
The monthly rent is 25,000 rupees, payable by the 5th of each month.
## 3 Security deposit
The tenant pays a security deposit of two months' rent, refunded within 30 days of vacating.
"""


@pytest.fixture
def rag_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("PFA_RAG_DIR", str(tmp_path / "rag"))
    monkeypatch.setattr(embed, "server_embed", fake_embed)
    monkeypatch.setattr(embed, "model_name", lambda: FAKE_MODEL)
    vectors._cache.clear()
    return tmp_path


def _req(tmp_path, document_id: int | str = 7, text=RENT, name="rent.md") -> IngestRequest:
    f = tmp_path / name
    f.write_text(text, encoding="utf-8")
    return IngestRequest(document_id=document_id, path=str(f), collection="personal", doc_type="agreement",
                         title="Rent agreement")


def test_ingest_returns_contract_shape_and_fills_the_index(rag_dir):
    out = ingest.ingest(_req(rag_dir))
    assert set(out) == {"document_id", "chunks", "parents", "tokens", "pages", "embed_model", "content_hash", "ms",
                        "warnings"}
    assert out["document_id"] == 7 and out["chunks"] == 3 and out["parents"] == 3 and out["pages"] is None
    assert out["embed_model"] == FAKE_MODEL and len(out["content_hash"]) == 64 and out["warnings"] == []
    with store.session() as db:
        ids = keyword.search(db, "security deposit refund", 5, None)
        hit = store.hits(db, ids[:1])[ids[0]]
    assert hit.section_path == "Rent Agreement > 3 Security deposit" and hit.document_id == 7
    assert hit.embed_text.startswith("Rent agreement | Rent Agreement > 3 Security deposit\n")
    assert hit.parent_text.startswith("3 Security deposit\n")
    assert vectors.load().ntotal == 3
    found = vectors.search(fake_embed(["monthly rent payable"])[0], 1, None)
    assert found[0][0] in {i for i in range(1, 10)}


def test_reingest_replaces_and_delete_removes(rag_dir):
    ingest.ingest(_req(rag_dir))
    other = ingest.ingest(_req(rag_dir, document_id="doc-b", text="# Other\nUnrelated text about loans.", name="b.md"))
    assert other["chunks"] == 1
    ingest.ingest(_req(rag_dir, text=RENT + "## 4 Notice\nOne month's notice.\n"))
    st = ingest.status()
    assert st["documents"] == 2 and st["chunks"] == 5 and st["embed_model"] == FAKE_MODEL and st["index_bytes"] > 0
    assert vectors.load().ntotal == 5
    assert ingest.delete("7") == {"removed_chunks": 4}  # the integer id given as text (URL path)
    assert ingest.status()["chunks"] == 1 and vectors.load().ntotal == 1
    with store.session() as db:
        assert keyword.search(db, "security deposit", 5, None) == []
    assert ingest.delete("7") == {"removed_chunks": 0}


def test_dimension_change_restarts_the_vector_index(rag_dir, monkeypatch):
    ingest.ingest(_req(rag_dir))
    monkeypatch.setattr(embed, "server_embed", lambda texts: np.ones((len(texts), 8), dtype=np.float32) / 8 ** 0.5)
    out = ingest.ingest(_req(rag_dir, document_id=8, name="r2.md"))
    assert any("dimension changed" in w for w in out["warnings"])
    assert vectors.load().d == 8 and vectors.load().ntotal == 3


def test_fts_query_quotes_terms():
    assert keyword.fts_query('What is "Section 80C(1)" - limit?') == '"section" OR "80c" OR "1" OR "limit"'
    assert keyword.fts_query("what is the") == ""


def test_worker_routes(rag_dir):
    from ai.worker import app

    client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)
    req = _req(rag_dir).model_dump()
    r = client.post("/ingest", json=req)
    assert r.status_code == 200 and r.json()["chunks"] == 3
    assert client.get("/rag/status").json()["documents"] == 1
    r = client.delete("/documents/7")
    assert r.status_code == 200 and r.json() == {"removed_chunks": 3}
    r = client.post("/ingest", json={**req, "path": str(rag_dir / "missing.pdf")})
    assert r.status_code == 404 and r.json()["code"] == "not_found"
    (rag_dir / "x.docx").write_bytes(b"PK")
    r = client.post("/ingest", json={**req, "path": str(rag_dir / "x.docx")})
    assert r.status_code == 415 and r.json()["code"] == "unsupported_type"
    r = client.post("/ingest", json={**req, "collection": "nope"})
    assert r.status_code == 400 and r.json()["code"] == "bad_request"


def test_embed_server_down_maps_to_embed_unavailable(rag_dir, monkeypatch):
    from ai import embeddings

    def down(_texts):
        raise WorkerError("llm_unavailable", "the embedding server is not answering")

    monkeypatch.setattr(embed, "server_embed", REAL_SERVER_EMBED)
    monkeypatch.setattr(embeddings, "embed", down)
    with pytest.raises(WorkerError) as e:
        ingest.ingest(_req(rag_dir))
    assert e.value.code == "embed_unavailable" and e.value.status == 503
    assert ingest.status()["documents"] == 0  # nothing half-written

