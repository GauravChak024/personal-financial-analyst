"""The retrieval pipeline."""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from ai.errors import WorkerError
from ai.rag import embed, ingest, rerank, retrieve, vectors
from ai.rag.config import Settings
from ai.rag.fusion import rrf
from ai.rag.schemas import Filters, IngestRequest, RetrieveRequest
from ai.tests.rag_fakes import FAKE_MODEL, fake_embed, fake_rerank

CFG = Settings(threshold=0.5, candidates=30, rrf_k=60, whole_document_tokens=8000)

RENT = """# Rent Agreement
## 2 Rent
The monthly rent is 25,000 rupees, payable by the 5th of each month.
## 3 Security deposit
The tenant pays a security deposit of two months' rent, refunded within 30 days of vacating.
"""
LONG = "# Home Loan\n## 7 Prepayment\n" + "\n\n".join(
    f"Clause 7.{i}: prepayment of the floating rate loan is allowed without charges, rule {i}. " * 6
    for i in range(1, 7))
FAQ_25 = "# Tax FAQ 2025-26\n\nQ1. What is the 80C limit?\nA. The limit is 1,50,000 rupees.\n\n" \
         "Q2. Is HRA exempt?\nA. Partly, under section 10(13A).\n\nQ3. What is the standard deduction?\nA. 75,000.\n"
FAQ_24 = "# Tax FAQ 2024-25\n\nQ1. What is the standard deduction?\nA. 50,000 in the old year.\n\n" \
         "Q2. Is HRA exempt?\nA. Yes.\n\nQ3. What is 87A?\nA. A rebate.\n"


@pytest.fixture
def corpus(tmp_path, monkeypatch):
    monkeypatch.setenv("PFA_RAG_DIR", str(tmp_path / "rag"))
    monkeypatch.setattr(embed, "server_embed", fake_embed)
    monkeypatch.setattr(embed, "model_name", lambda: FAKE_MODEL)
    vectors._cache.clear()
    docs = [("rent", RENT, "personal", "agreement", None, "Rent agreement"),
            ("loan", LONG, "personal", "agreement", None, "Home loan agreement"),
            (25, FAQ_25, "tax-rules", "faq", "2025-26", "Tax FAQ"),
            (24, FAQ_24, "tax-rules", "faq", "2024-25", "Tax FAQ")]
    for doc_id, text, coll, dtype, year, title in docs:
        f = tmp_path / f"{doc_id}.md"
        f.write_text(text, encoding="utf-8")
        ingest.ingest(IngestRequest(document_id=doc_id, path=str(f), collection=coll, doc_type=dtype, tax_year=year,
                                    title=title))
    return tmp_path


def _ask(query: str, mode: retrieve.Mode = "hybrid_rerank", **kw) -> dict:
    filters = kw.pop("filters", Filters())
    req = RetrieveRequest(query=query, filters=filters, **kw)
    return retrieve.retrieve(req, reranker=fake_rerank, cfg=CFG, mode=mode)


def test_shape_ranking_and_timings(corpus):
    out = _ask("how much is the security deposit refunded")
    assert set(out) == {"found", "best_score", "threshold", "results", "signals", "timings_ms"}
    assert out["signals"]["reranked"] is True and 0 < out["signals"]["best_vector_score"] <= 1
    assert out["found"] is True and out["threshold"] == 0.5 and out["best_score"] >= 0.5
    top = out["results"][0]
    assert set(top) == {"document_id", "title", "collection", "doc_type", "tax_year", "section_path", "page",
                        "chunk_id", "text", "snippet", "rrf_score", "rerank_score"}
    assert top["document_id"] == "rent" and top["section_path"] == "Rent Agreement > 3 Security deposit"
    assert top["text"].startswith("3 Security deposit\n") and "two months" in top["snippet"]
    assert top["rrf_score"] > 0 and top["rerank_score"] == out["best_score"]
    assert set(out["timings_ms"]) == {"filter", "bm25", "embed", "vector", "fusion", "rerank", "expand", "total"}


def test_not_found_below_threshold(corpus):
    out = _ask("vehicle insurance claim for windscreen")
    assert out["found"] is False and (out["best_score"] or 0) < 0.5


def test_filters(corpus):
    out = _ask("what is the standard deduction", filters=Filters(collections=["tax-rules"], tax_year="2025-26"))
    assert {r["document_id"] for r in out["results"]} == {25}
    assert "75,000" in out["results"][0]["text"]
    out = _ask("what is the standard deduction", filters=Filters(tax_year="2024-25"), k=20)
    assert 25 not in {r["document_id"] for r in out["results"]}
    assert {"rent", "loan"} & {r["document_id"] for r in out["results"]}  # year-less documents stay in
    out = _ask("prepayment charges", filters=Filters(doc_types=["faq"]))
    assert all(r["doc_type"] == "faq" for r in out["results"])


def test_excluded_documents_never_come_back(corpus):
    ids = {str(r["document_id"]) for r in _ask("what is the standard deduction", k=20)["results"]}
    gone = sorted(ids)[0]
    left = _ask("what is the standard deduction", filters=Filters(exclude_document_ids=[gone]), k=20)["results"]
    assert ids and gone not in {str(r["document_id"]) for r in left}


def test_parent_expansion_dedupes_sections(corpus):
    out = _ask("prepayment floating rate loan charges clause", k=5)
    parents = [r["text"] for r in out["results"]]
    assert len(parents) == len(set(parents))
    loan = [r for r in out["results"] if r["document_id"] == "loan"]
    assert loan and loan[0]["section_path"] == "Home Loan > 7 Prepayment"


def test_whole_document_shortcut(corpus):
    out = _ask("summarise this agreement", filters=Filters(document_ids=["rent"]))
    whole = out["whole_document"]
    assert whole["document_id"] == "rent" and "security deposit" in whole["text"] and whole["tokens"] < 8000
    assert out["found"] is True
    assert "whole_document" not in _ask("security deposit", filters=Filters(collections=["personal"]))


def test_rewrite_once_when_weak(corpus):
    calls = []

    def rewriter(q: str) -> str:
        calls.append(q)
        return "security deposit refunded"

    req = RetrieveRequest(query="when do I get my money back after moving out", rewrite=True)
    out = retrieve.retrieve(req, reranker=fake_rerank, rewriter=rewriter, cfg=CFG)
    assert calls == ["when do I get my money back after moving out"]
    assert out["rewritten_query"] == "security deposit refunded" and out["found"] is True
    assert "first_pass" in out["timings_ms"]
    strong = retrieve.retrieve(RetrieveRequest(query="security deposit refunded", rewrite=True),
                               reranker=fake_rerank, rewriter=rewriter, cfg=CFG)
    assert len(calls) == 1 and "rewritten_query" not in strong


def test_ablation_modes(corpus):
    naive = _ask("security deposit", mode="naive")
    hybrid = _ask("security deposit", mode="hybrid")
    for out in (naive, hybrid):
        assert out["best_score"] is None and out["results"][0]["rerank_score"] is None
        assert out["results"][0]["document_id"] == "rent"
    assert naive["results"][0]["rrf_score"] is None and hybrid["results"][0]["rrf_score"] > 0


def test_rrf():
    assert rrf([[1, 2, 3], [3, 1]], k=60)[0][0] == 1
    fused = dict(rrf([[1, 2], [2]], k=60))
    assert fused[2] == pytest.approx(1 / 62 + 1 / 61) and fused[1] == pytest.approx(1 / 61)


def test_rerank_client(monkeypatch):
    class Resp:
        def raise_for_status(self):
            pass

        def json(self):
            return {"results": [{"index": 1, "relevance_score": -2.0}, {"index": 0, "relevance_score": 3.0}]}

    sent = {}

    def post(url, json, timeout):
        sent.update(url=url, body=json)
        return Resp()

    monkeypatch.setattr(httpx, "post", post)
    scores = rerank.server_rerank("q", ["a", "b"])
    assert scores == [pytest.approx(rerank.sigmoid(3.0)), pytest.approx(rerank.sigmoid(-2.0))]
    assert sent["url"].endswith("/v1/rerank") and sent["body"]["documents"] == ["a", "b"]

    def down(*a, **kw):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(httpx, "post", down)
    with pytest.raises(WorkerError) as e:
        rerank.server_rerank("q", ["a"])
    assert e.value.code == "rerank_unavailable" and e.value.status == 503


def test_retrieve_route(corpus, monkeypatch):
    from ai.worker import app

    monkeypatch.setattr(retrieve, "server_rerank", fake_rerank)
    client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)
    r = client.post("/retrieve", json={"query": "monthly rent payable", "filters": {"collections": ["personal"]},
                                       "k": 3})
    assert r.status_code == 200
    body = r.json()
    assert body["results"][0]["section_path"] == "Rent Agreement > 2 Rent" and len(body["results"]) <= 3
    assert client.post("/retrieve", json={"query": ""}).json()["code"] == "bad_request"


def test_rerank_reads_only_the_top_candidates_and_their_start(corpus):
    seen: list[list[str]] = []

    def spy(query: str, docs: list[str]) -> list[float]:
        seen.append(docs)
        return fake_rerank(query, docs)

    cfg = Settings(threshold=0.5, candidates=30, rrf_k=60, whole_document_tokens=8000, rerank_top=3,
                   rerank_max_chars=40)
    retrieve.retrieve(RetrieveRequest(query="rent deposit loan prepayment tax"), reranker=spy, cfg=cfg)
    assert len(seen[0]) == 3 and all(len(d) <= 40 for d in seen[0])


def test_rerank_skipped_only_when_retrievers_agree_and_match_closely(corpus):
    calls: list[str] = []

    def spy(query: str, docs: list[str]) -> list[float]:
        calls.append(query)
        return fake_rerank(query, docs)

    import dataclasses

    gated = dataclasses.replace(CFG, rerank_when="ambiguous", skip_rerank_cosine=0.3)
    clear = retrieve.retrieve(RetrieveRequest(query="security deposit refunded within 30 days of vacating"),
                              reranker=spy, cfg=gated)
    assert clear["signals"] == {"best_vector_score": clear["signals"]["best_vector_score"], "retrievers_agree": True,
                                "reranked": False}
    assert clear["found"] is True and clear["best_score"] is None and calls == []
    assert clear["results"][0]["section_path"] == "Rent Agreement > 3 Security deposit"
    strict = dataclasses.replace(gated, skip_rerank_cosine=1.0)  # never confident enough: always reranks
    out = retrieve.retrieve(RetrieveRequest(query="security deposit refunded within 30 days of vacating"),
                            reranker=spy, cfg=strict)
    assert out["signals"]["reranked"] is True and len(calls) == 1
