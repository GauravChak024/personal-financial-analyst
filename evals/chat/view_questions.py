"""Questions about charts and expired documents.

A chart answer must never claim charts are impossible. The expired policy must be left out, except for its own year.
"""

from __future__ import annotations

from evals.chat.questions import FY, Q, Truth

NO_REFUSAL = ["can't", "cannot", "unable to", "charting tool"]


def build(rows: list[dict]) -> list[Q]:
    t = Truth(rows)
    top = max(t.by_category().items(), key=lambda kv: kv[1][0])
    return [
        Q("g01", "Show me a pie chart of my spending by category this year", "spending-questions",
          amounts=[top[1][0], t.spend(*FY)], names=[top[0]], absent=NO_REFUSAL),
        Q("g02", "Graph my total spending per month this financial year", "spending-questions",
          amounts=[max(t.by_month().values())], also_ok=["free-sql"], absent=NO_REFUSAL),
        Q("v01", "What is the compulsory deductible on my bike insurance?", "documents-qa", names=["2025"],
          absent=["1,100"]),
        Q("v02", "What was the compulsory deductible on my bike insurance in 2024?", "documents-qa", names=["1,100"]),
    ]
