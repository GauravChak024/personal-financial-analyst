"""The retrieval arithmetic on small hand-made examples."""

from __future__ import annotations

import pytest

from evals.rag import faithfulness, metrics


def _r(doc, path, page=None):
    return {"document_id": doc, "section_path": path, "page": page}


def test_hit_rank_and_scores():
    results = [_r(2, "Loan > 5 Charges"), _r(1, "Policy > 3 Waiting periods > 3.2 Pre-existing diseases")]
    assert metrics.hit_rank(results, 1, ("3.2 Pre-existing",)) == 2
    assert metrics.hit_rank(results, 2, ("3.2 Pre-existing",)) is None
    assert metrics.hit_rank(results, 1, ("2.5 Cataract", "3.2 Pre")) == 2
    ranks = [1, 2, None, 5]
    assert metrics.hit_at(ranks, 1) == 0.25 and metrics.hit_at(ranks, 5) == 0.75
    assert metrics.mrr(ranks) == pytest.approx((1 + 0.5 + 0.2) / 4)


def test_not_found_and_threshold_choice():
    answerable = [0.9, 0.8, 0.6, 0.35]
    unanswerable = [0.01, 0.05, 0.2, 0.4]
    nf = metrics.not_found_at(0.3, answerable, unanswerable)
    assert nf.recall == 0.75 and nf.false_refusals == 0 and nf.precision == 1.0
    best = metrics.choose_threshold(answerable, unanswerable)
    assert 0.2 < best.threshold < 0.35 and best.balanced_accuracy == pytest.approx(0.875)  # fewer false refusals
    perfect = metrics.choose_threshold([0.9, 0.7], [0.1, 0.2])
    assert perfect.balanced_accuracy == 1.0 and perfect.threshold == pytest.approx(0.433, abs=1e-3)  # log-odds mid
    tiny = metrics.choose_threshold([0.06, 0.9], [0.004, 0.01])
    assert 0.01 < tiny.threshold < 0.06 and tiny.threshold == pytest.approx(0.0248, abs=1e-3)


def test_faithfulness_helpers():
    results = [_r(1, "Policy > 5 Co-payment"), _r(3, "Rent > 3. Security deposit")]
    assert faithfulness.cited(results, 2, 3, ("3. Security",))
    assert not faithfulness.cited(results, 1, 3, ("3. Security",)) and not faithfulness.cited(results, 0, 3, ("3.",))
    assert faithfulness.facts_present("Refunded within  30 Days of vacating", ("30 days",))
    assert not faithfulness.facts_present("within a month", ("30 days",))


def test_not_found_from_flags():
    nf = metrics.not_found_flags([True, True, False, True], [False, False, True], 0.1)
    assert nf.recall == pytest.approx(2 / 3) and nf.false_refusals == 0.25 and nf.precision == pytest.approx(2 / 3)


def test_report_default_choice_and_projection():
    from evals.rag import report

    bench = [{"n": 10, "tokens": 256, "prompt_tokens": 2800, "ms": 3300, "tok_per_s": 848},
             {"n": 10, "tokens": 128, "prompt_tokens": 1520, "ms": 1800, "tok_per_s": 844}]
    assert report.full_rerank_ms(10, 256, bench) == 3300
    assert report.full_rerank_ms(20, 128, bench) == pytest.approx(20 * (128 + 24) / 846 * 1000, rel=0.01)

    def v(mrr, hit1, worst, avg=None):
        return {"mrr": mrr, "hit@1": hit1, "not_found": {"balanced_accuracy": 0.9},
                "latency": {"full_worst_ms": worst, "full_total_ms": avg or worst}}

    variants = {"big": v(0.99, 0.98, 9000), "small": v(0.99, 0.98, 2000), "hybrid": v(0.97, 0.94, 150),
                "gated-big": v(0.99, 0.98, 6000, avg=1500)}  # cheap on average, but over budget when it reranks
    d = report.choose_default(variants)
    assert d["name"] == "small" and d["within_budget"] and d["best_overall"] == "gated-big"
    variants["big"] = v(0.999, 1.0, 9000)
    d = report.choose_default(variants)
    assert d["name"] == "small" and d["best_overall"] == "big" and d["gain_of_best"]["hit@1"] == pytest.approx(0.02)
