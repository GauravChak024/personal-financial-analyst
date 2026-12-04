"""Writes the six made-up documents and lists them with the page each section starts on.

Run: python -m evals.rag.corpus --out evals/synthetic/out/rag
"""

from __future__ import annotations

import argparse
import json
from dataclasses import asdict, dataclass, field
from pathlib import Path

from evals.rag import docs_personal as personal
from evals.rag import docs_tax as tax
from evals.rag.pdf_doc import Heading, write_document

DEFAULT_OUT = Path(__file__).resolve().parents[1] / "synthetic" / "out" / "rag"


@dataclass
class DocSpec:
    key: str
    document_id: int
    file: str
    collection: str
    doc_type: str
    tax_year: str | None
    title: str
    section_pages: dict[str, int] = field(default_factory=dict)  # heading → page of its content (PDFs)

    def ingest_body(self, folder: Path) -> dict:
        return {"document_id": self.document_id, "path": str(folder / self.file), "collection": self.collection,
                "doc_type": self.doc_type, "tax_year": self.tax_year, "title": self.title, "source_url": None}


def build(out: Path) -> list[DocSpec]:
    out.mkdir(parents=True, exist_ok=True)
    specs = [
        DocSpec("policy", 1, "health_policy.pdf", "personal", "policy", None, personal.POLICY_TITLE),
        DocSpec("loan", 2, "home_loan_agreement.pdf", "personal", "agreement", None, personal.LOAN_TITLE),
        DocSpec("rent", 3, "rent_agreement.html", "personal", "agreement", None, personal.RENT_TITLE),
        DocSpec("faq25", 4, "tax_faq_2025-26.md", "tax-rules", "faq", "2025-26", tax.FAQ_2025_TITLE),
        DocSpec("faq24", 5, "tax_faq_2024-25.md", "tax-rules", "faq", "2024-25", tax.FAQ_2024_TITLE),
        DocSpec("act", 6, "illustrative_act.txt", "tax-rules", "act", "2025-26", tax.ACT_TITLE),
    ]
    for spec, items, header in [(specs[0], personal.POLICY, "NORTHWIND ASSURANCE - SYNTHETIC POLICY WORDING"),
                                (specs[1], personal.LOAN, "LAKEVIEW HOUSING FINANCE - SYNTHETIC AGREEMENT")]:
        pages = write_document(out / spec.file, items, running_header=header)
        for i, it in enumerate(items):
            if isinstance(it, Heading):
                nxt = next((j for j in range(i + 1, len(items)) if not isinstance(items[j], Heading)), i)
                spec.section_pages[it.text] = pages[nxt]
    (out / specs[2].file).write_text(personal.RENT_HTML, encoding="utf-8")
    (out / specs[3].file).write_text(tax.FAQ_2025, encoding="utf-8")
    (out / specs[4].file).write_text(tax.FAQ_2024, encoding="utf-8")
    (out / specs[5].file).write_text(tax.ACT, encoding="utf-8")
    return specs


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    specs = build(ap.parse_args().out)
    print(json.dumps([asdict(s) for s in specs], indent=2))


if __name__ == "__main__":
    main()
