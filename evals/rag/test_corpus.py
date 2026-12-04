"""Every question's section really is in the corpus, on the stated page."""

from __future__ import annotations

import pytest

from ai.rag.chunk import chunk_document
from ai.rag.parse import parse_file
from evals.rag.corpus import build
from evals.rag.gold import ANSWERABLE, UNANSWERABLE


@pytest.fixture(scope="module")
def chunked(tmp_path_factory):
    out = tmp_path_factory.mktemp("rag_corpus")
    specs = build(out)
    return {s.key: (s, chunk_document(parse_file(out / s.file))) for s in specs}


def test_gold_sections_exist_and_hold_the_facts(chunked):
    assert len(ANSWERABLE) >= 40 and len(UNANSWERABLE) >= 10
    assert len({q.id for q in ANSWERABLE} | {q.id for q in UNANSWERABLE}) == len(ANSWERABLE) + len(UNANSWERABLE)
    for q in ANSWERABLE:
        _, parents = chunked[q.doc]
        matches = [p for p in parents if p.section_path and p.section_path[-1].startswith(q.sections)]
        assert matches, f"{q.id}: no section {q.sections}"
        text = " ".join(p.text for p in matches).lower()
        for fact in q.facts:
            assert fact.lower() in text, f"{q.id}: {fact!r} not in {q.sections}"


def test_pdf_pages_are_recorded(chunked):
    spec, parents = chunked["policy"]
    assert max(spec.section_pages.values()) >= 3
    for p in parents:
        if len(p.section_path) > 1:
            assert spec.section_pages[p.section_path[-1]] == p.page, p.section_path
