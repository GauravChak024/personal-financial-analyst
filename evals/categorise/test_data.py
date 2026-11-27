"""The categorisation eval's data and grading helpers (no model calls)."""

from __future__ import annotations

from evals.categorise.data import CAT_ID, CATEGORIES, NOVEL, NOVEL_COUNTERPARTY, with_novel_merchants, year
from evals.categorise.run import bands, grade


def test_year_is_the_non_transfer_truth_in_contract_shape():
    rows = year(7)
    assert len(rows) == 284 and len({r.txn.id for r in rows}) == 284
    assert {r.gold for r in rows} <= set(CAT_ID.values())
    upi = [r for r in rows if r.txn.channel == "UPI"]
    assert upi and all(r.txn.upi_handle and "@" in r.txn.upi_handle and "-" not in r.txn.upi_handle for r in upi)
    assert rows == sorted(rows, key=lambda r: r.txn.date)


def test_categories_match_node_defaults_offered_to_the_worker():
    names = [c.name for c in CATEGORIES]
    assert len(names) == len(set(names)) == 30
    assert "Transfer" not in names and "Credit card bill" not in names  # Node's stage 0


def test_novel_merchants_leave_no_trace_of_the_originals():
    rows = with_novel_merchants([r for r in year(7) if r.month == "2026-03"])
    originals = [k for k in NOVEL if not k.islower()] + list(NOVEL_COUNTERPARTY)
    for r in rows:
        blob = f"{r.txn.narration}|{r.txn.counterparty}|{r.txn.upi_handle}"
        assert not [k for k in originals if k in blob and k != "AMAZON"], blob
    described = " ".join((c.description or "").upper() for c in CATEGORIES)
    assert not [v for v in NOVEL.values() if not v.islower() and v.split()[0] in described]


def test_grading_counts_no_answer_as_wrong():
    g = grade([1, 2, 3, 3], [1, None, 3, 2], [0.9, None, 0.75, 0.3])
    assert g["accuracy"] == 0.5 and g["answered"] == 3
    assert g["bands"] == {"≥0.85": {"n": 1, "accuracy": 1.0}, "0.70–0.85": {"n": 1, "accuracy": 1.0},
                          "<0.70": {"n": 1, "accuracy": 0.0}}
    assert bands([1], [1], [None]) == {}
