"""Structure-aware chunking."""

from __future__ import annotations

import re

from ai.rag import tokens
from ai.rag.chunk import CHILD_MAX, PARENT_MAX, chunk_document, header
from ai.rag.parse_text import parse_text
from ai.rag.sections import build_sections
from ai.rag.types import Block, ParsedDoc


def _para(i: int, words: int = 60) -> str:
    return f"Paragraph {i}: " + " ".join(f"word{j}" for j in range(words)) + "."


def test_section_paths_follow_heading_levels():
    doc = parse_text("# Policy\nIntro.\n## 4 Exclusions\nGeneral.\n### 4.2 Waiting period\n36 months.\n"
                     "## 5 Claims\nWithin 48 hours.\n")
    paths = [(s.path, [b.text for b in s.blocks]) for s in build_sections(doc.blocks)]
    assert paths == [
        (("Policy",), ["Intro."]),
        (("Policy", "4 Exclusions"), ["General."]),
        (("Policy", "4 Exclusions", "4.2 Waiting period"), ["36 months."]),
        (("Policy", "5 Claims"), ["Within 48 hours."]),
    ]


def test_parents_and_children_respect_sizes_and_never_cut_blocks():
    blocks = [Block("heading", "Long section", 1, 1)] + [Block("text", _para(i), 1 + i // 10) for i in range(40)]
    parents = chunk_document(ParsedDoc(blocks, 4))
    assert len(parents) > 1
    for p in parents:
        assert p.tokens <= PARENT_MAX + 10
        assert p.text.startswith("Long section\n")
        assert p.section_path == ("Long section",)
        for c in p.children:
            assert c.tokens <= CHILD_MAX
            assert all(part.startswith("Paragraph ") for part in c.text.split("\n\n"))  # whole paragraphs only
    children = [c for p in parents for c in p.children]
    assert sum(c.text.count("Paragraph ") for c in children) == 40  # every paragraph exactly once
    assert children[-1].page == 4


def test_table_stays_whole_even_when_large():
    rows = "\n".join(f"EX-{i:02d} | Exclusion number {i} described at some length | Not covered" for i in range(80))
    blocks = [Block("heading", "Exclusions", 2, 1), Block("text", "See the table.", 2),
              Block("table", "Table 2: Exclusions\n" + rows, 2)]
    parents = chunk_document(ParsedDoc(blocks, 2))
    tables = [c for p in parents for c in p.children if c.text.startswith("Table 2")]
    assert len(tables) == 1 and tables[0].tokens > CHILD_MAX and "EX-79" in tables[0].text


def test_faq_one_question_and_answer_per_chunk():
    faq = "# Tax FAQ\n\n" + "\n\n".join(f"Q{i}. Question number {i} about deductions?\nA. Answer {i} is here."
                                        for i in range(1, 5))
    parents = chunk_document(parse_text(faq))
    assert len(parents) == 4
    for i, p in enumerate(parents, 1):
        assert p.section_path == ("Tax FAQ", f"Q{i}. Question number {i} about deductions?")
        assert [c.text for c in p.children] == [f"A. Answer {i} is here."]
        assert p.text == f"Q{i}. Question number {i} about deductions?\nA. Answer {i} is here."


def test_fallback_without_headings_uses_overlap():
    text = " ".join(f"Sentence {i} talks about rent and deposits in plain words." for i in range(400))
    parents = chunk_document(ParsedDoc([Block("text", text, None)]))
    children = [c for p in parents for c in p.children]
    assert all(p.section_path == () for p in parents)
    assert len(children) > 3 and all(c.tokens <= 450 for c in children)
    a, b = parents[0].children[0].text, parents[0].children[1].text
    last = re.findall(r"Sentence (\d+) ", a)[-1]
    assert f"Sentence {last} " in b  # the tail of one child reappears at the head of the next


def test_contextual_header():
    assert header("Tax FAQ", "Deductions > 80C", "2025-26") == "Tax FAQ | Deductions > 80C | 2025-26\n"
    assert header("Rent agreement", "", None) == "Rent agreement\n"
    assert tokens.count("abcd" * 10) == 10
