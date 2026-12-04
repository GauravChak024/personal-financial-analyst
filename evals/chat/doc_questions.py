"""Document questions: the answer must state the facts and name the section, or say "not found" without a figure."""

from __future__ import annotations

from evals.chat.questions import Q
from evals.rag.gold import ANSWERABLE, UNANSWERABLE

# (gold id, extra names the answer must contain: the cited section), chosen to cover all five documents
PICKS = [("p01", ["3.2"]), ("r02", ["security deposit"]), ("l04", ["4.1"]), ("p03", []), ("a02", ["127"]),
         ("f03", [])]
NOT_FOUND = ["u01", "u08"]
# Needs a document and the payments: (question, the document's amount, the category paid, a month the answer must name).
# The rental agreement starts in June 2026, after every payment in the data, and the answer has to notice.
AGAINST_PAYMENTS = [("Does the rent I pay match my rental agreement?", 28000, "Rent", ["2026-06"]),
                    ("Is the EMI I pay the same as in my home loan agreement?", 39500, "EMI", [])]


def load(rows: list[dict]) -> list[Q]:
    """rows: the made-up year's transactions, for what was really paid."""
    gold = {g.id: g for g in ANSWERABLE}
    qs = []
    for i, (gid, cite) in enumerate(PICKS, start=1):
        g = gold[gid]
        question = g.question + (f" (tax year {g.filters['tax_year']})" if g.filters.get("tax_year") else "")
        also = ["tax-rules-explainer"] if g.doc.startswith("faq") else []  # the rules pack answers these too
        qs.append(Q(f"d{i:02d}", question, "documents-qa", names=[*g.facts, *cite], also_ok=also))
    un = {u.id: u for u in UNANSWERABLE}
    for j, uid in enumerate(NOT_FOUND, start=len(PICKS) + 1):
        qs.append(Q(f"d{j:02d}", un[uid].question, "documents-qa", names=["not found"], refuse=True))
    for j, (question, agreed, category, months) in enumerate(AGAINST_PAYMENTS, start=len(qs) + 1):
        [paid] = {-r["amount_paise"] for r in rows if r["category"] == category}  # the same amount every month
        qs.append(Q(f"d{j:02d}", question, "documents-and-payments", amounts=[agreed * 100, paid], months=months))
    return qs
