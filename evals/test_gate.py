"""The eval gate notices a drop, allows the slack, and treats a missing score as a drop."""

from evals.gate import share, worse


def test_worse():
    base = {"hit@1": 0.98, "mrr": 0.99}
    assert worse("rag", {"hit@1": 0.98, "mrr": 1.0}, base, 0) == []
    assert worse("rag", {"hit@1": 0.97, "mrr": 0.99}, base, 0.01) == []
    assert worse("rag", {"hit@1": 0.9, "mrr": 0.99}, base, 0.01) == ["rag hit@1: 0.98 → 0.9"]
    assert worse("rag", {"hit@1": 0.98}, base, 0.01) == ["rag mrr: 0.99 → None"]


def test_share():
    assert share("12/12") == 1.0
    assert share("3/4") == 0.75
