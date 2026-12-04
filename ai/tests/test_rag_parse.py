"""Knowledge-base parsers: PDF headings / tables / pages, HTML, TXT/MD, and the error codes."""

from __future__ import annotations

import pytest

from ai.errors import WorkerError
from ai.rag.parse import parse_file
from ai.rag.parse_html import parse_html
from ai.rag.parse_text import parse_text
from evals.rag.pdf_doc import Heading, Para, Table, write_document

POLICY = [
    Heading("Synthetic Health Policy", 1),
    Heading("1 Definitions", 2),
    Para("Hospital means an institution with at least ten inpatient beds and a qualified doctor on duty."),
    Heading("4 Exclusions", 2),
    Heading("4.2 Waiting period", 3),
    Para("Pre-existing diseases are covered after 36 months of continuous coverage."),
    Table("Table 2: Exclusions", [["Code", "Exclusion", "Waiting"], ["EX-01", "Cosmetic surgery", "Not covered"],
                                  ["EX-02", "Dental treatment unless due to accident", "24 months"]]),
    Para("(a) first item of a list."),
    Para("(b) second item of a list."),
] + [Para(f"Filler paragraph {i}. " + "Some more words to fill the page. " * 12) for i in range(25)] + [
    Heading("9 Claims", 2),
    Para("Claims must be intimated within 48 hours of admission."),
]


@pytest.fixture(scope="module")
def policy_pdf(tmp_path_factory):
    path = tmp_path_factory.mktemp("rag") / "policy.pdf"
    pages = write_document(path, POLICY, running_header="SYNTHETIC POLICY - not a real document")
    return path, pages


def test_pdf_headings_levels_and_pages(policy_pdf):
    path, pages = policy_pdf
    doc = parse_file(path)
    heads = [(b.text, b.level, b.page) for b in doc.blocks if b.kind == "heading"]
    titles = [h[0] for h in heads]
    assert titles == ["Synthetic Health Policy", "1 Definitions", "4 Exclusions", "4.2 Waiting period", "9 Claims"]
    level = {t: lv for t, lv, _ in heads}
    assert level["Synthetic Health Policy"] < level["4 Exclusions"] < level["4.2 Waiting period"]
    assert level["1 Definitions"] == level["9 Claims"]
    assert doc.pages == pages[-1] and pages[-1] >= 2
    claims = next(b for b in doc.blocks if b.text == "9 Claims")
    assert claims.page == pages[-2]


def test_pdf_table_kept_whole_with_caption(policy_pdf):
    doc = parse_file(policy_pdf[0])
    tables = [b for b in doc.blocks if b.kind == "table"]
    assert len(tables) == 1
    lines = tables[0].text.splitlines()
    assert lines[0] == "Table 2: Exclusions"
    assert lines[1] == "Code | Exclusion | Waiting"
    assert "EX-02 | Dental treatment unless due to accident | 24 months" in lines
    assert not any("EX-01" in b.text for b in doc.blocks if b.kind != "table")  # table words stay out of paragraphs


def test_pdf_drops_running_header_and_page_numbers_and_splits_list_items(policy_pdf):
    doc = parse_file(policy_pdf[0])
    assert not any("SYNTHETIC POLICY" in b.text or "Page 1 of" in b.text for b in doc.blocks)
    texts = [b.text for b in doc.blocks if b.kind == "text"]
    assert "(a) first item of a list." in texts and "(b) second item of a list." in texts


def test_protected_pdf_is_refused(tmp_path):
    path = tmp_path / "locked.pdf"
    write_document(path, [Para("secret")], password="pw")
    with pytest.raises(WorkerError) as e:
        parse_file(path)
    assert e.value.code == "password_protected"


def test_html_blocks():
    doc = parse_html("""<html><head><title>x</title><style>p{}</style></head><body>
      <nav>Home | About</nav>
      <h1>Rent FAQ</h1><p>Intro &amp; scope.</p>
      <h2>Deposit</h2><p>The deposit is <b>two</b> months of rent.</p>
      <ul><li>Refunded in 30 days</li><li>No interest</li></ul>
      <table><caption>Table 1: Charges</caption><tr><th>Item</th><th>Amount</th></tr>
             <tr><td>Maintenance</td><td>2,000</td></tr></table>
      <div>Loose text in a div</div><script>alert(1)</script><footer>(c) site</footer></body></html>""")
    got = [(b.kind, b.level, b.text) for b in doc.blocks]
    assert got == [
        ("heading", 1, "Rent FAQ"), ("text", 0, "Intro & scope."),
        ("heading", 2, "Deposit"), ("text", 0, "The deposit is two months of rent."),
        ("text", 0, "• Refunded in 30 days"), ("text", 0, "• No interest"),
        ("table", 0, "Table 1: Charges\nItem | Amount\nMaintenance | 2,000"),
        ("text", 0, "Loose text in a div"),
    ]
    assert all(b.page is None for b in doc.blocks)


def test_text_and_markdown_blocks():
    doc = parse_text("# Home Loan Agreement\n\nIntro line one\ncontinues here.\n\n## 3 Interest\n"
                     "Interest is floating.\n- reset quarterly\n- linked to repo\n\nSection 12 Prepayment\n"
                     "No charges on floating loans.\n\nTable 4: Fees\n| Fee | Amount |\n|---|---|\n| Processing | 0.5% |\n")
    got = [(b.kind, b.level, b.text) for b in doc.blocks]
    assert got == [
        ("heading", 1, "Home Loan Agreement"), ("text", 0, "Intro line one continues here."),
        ("heading", 2, "3 Interest"), ("text", 0, "Interest is floating."),
        ("text", 0, "- reset quarterly"), ("text", 0, "- linked to repo"),
        ("heading", 2, "Section 12 Prepayment"), ("text", 0, "No charges on floating loans."),
        ("table", 0, "Table 4: Fees\nFee | Amount\nProcessing | 0.5%"),
    ]


def test_errors(tmp_path):
    for name, data, code in [("a.docx", b"PK\x03\x04", "unsupported_type"), ("e.txt", b"  \n\n ", "empty_document")]:
        f = tmp_path / name
        f.write_bytes(data)
        with pytest.raises(WorkerError) as e:
            parse_file(f)
        assert e.value.code == code
    with pytest.raises(WorkerError) as e:
        parse_file(tmp_path / "missing.pdf")
    assert e.value.code == "not_found"
