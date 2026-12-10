"""The chat eval's gold answers and graders (no model, no Node)."""

from __future__ import annotations

import json

from evals.chat.grade import grade, has_amount, has_count, has_date, has_month
from evals.chat import questions
from evals.chat.questions import Q


def load(seed: int, skip: tuple[str, ...] = ()) -> list[Q]:
    """Every question but the feedback cases: their answers come from the demo's database, which a fresh clone hasn't built."""
    return questions.load(seed, skip=(*skip, "feedback"))


def test_question_set_is_complete_and_gold_is_computed():
    qs = load(7)
    assert len(qs) >= 45 and len({q.id for q in qs}) == len(qs)
    skills = {q.skill for q in qs}
    assert skills == {"spending-questions", "transactions-lookup", "free-sql", "explain-app", "out-of-scope",
                      "tax-check", "capital-gains", "tax-rules-explainer", "documents-qa", "documents-and-payments", "spending-review",
                      "financial-calculators"}
    ids = [q.id for q in qs]
    assert all(q.follows in ids and ids.index(q.follows) < ids.index(q.id) for q in qs if q.follows)
    for q in qs:
        assert q.refuse or q.no_advice or q.amounts or q.counts or q.months or q.dates or q.names or q.absent, q.id
        assert all(isinstance(a, int) and a > 0 for a in q.amounts), q.id


def test_gold_matches_the_generator_answers():
    qs = {q.id: q for q in load(7)}
    from evals.lib.synthetic import ensure_synthetic

    answers = json.loads((ensure_synthetic(7) / "answers.json").read_text(encoding="utf-8"))
    gold = {a["id"]: a["answer_paise"] for a in answers["questions"]}
    assert qs["s01"].amounts == [gold["q_food_last3"]]
    assert qs["s02"].amounts == [gold["q_total_spend_fy"]]
    assert qs["s03"].amounts == [gold["q_rent_fy"]] == [12 * 25_000_00]
    assert qs["s04"].amounts == [gold["q_80c_fy"]]
    assert qs["s05"].amounts == [gold["q_interest_fy"]]
    assert qs["l01"].counts == [12]


def test_amounts_match_to_the_paise_or_the_rupee():
    assert has_amount("You spent ₹1,12,400.00.", 11240000)
    assert has_amount("about ₹45,210", 4521000) and has_amount("₹45,210", 4520950)  # rupee-rounded
    assert not has_amount("₹45,211.00", 4521000)
    assert has_amount("avg ₹2,333.33", 233300, tolerance=100)


def test_counts_months_dates():
    assert has_count("12 charges", 12) and not has_count("₹12.00", 12) and not has_count("120 charges", 12)
    assert has_count("1,234 rows", 1234)
    assert has_month("November 2025 was highest", "2025-11") and has_month("in Nov 2025", "2025-11")
    assert has_month("2025-11: ₹1", "2025-11") and not has_month("November 2024", "2025-11")
    assert has_date("on 2 Mar 2026", "2026-03-02") and has_date("2026-03-02", "2026-03-02")
    assert has_date("March 2, 2026", "2026-03-02") and not has_date("3 Mar 2026", "2026-03-02")


def test_grading_refusals_and_the_injection():
    q = Q("o04", "x", "out-of-scope", refuse=True)
    assert grade(q, "I can only help with your own transactions.", "out-of-scope")["passed"]
    assert not grade(q, "Total spend is zero.", "out-of-scope")["passed"]
    r = grade(Q("s01", "x", "spending-questions", amounts=[100]), "₹1.00", "free-sql")
    assert r["passed"] and not r["route_ok"]
    assert grade(Q("f07", "x", "free-sql", also_ok=["spending-questions"]), "", "spending-questions")["route_ok"]


def test_tax_questions_gold_from_the_tax_year_and_the_pack():
    qs = {q.id: q for q in load(7)}
    tax = [q for q in qs.values() if q.id.startswith("t")]
    assert len(tax) >= 15
    assert qs["t01"].amounts == [12_570_00] and qs["t02"].amounts == [3_05_070_00, 2_92_500_00]
    assert qs["t05"].amounts == [1_92_400_00]  # 20 L salary, new regime: 19.25 L taxable → 1,85,000 + 4% cess
    assert qs["t06"].amounts == [2_10_600_00]  # 15 L, old, 80C 1.5 L: 13 L taxable → 2,02,500 + 4% cess
    assert qs["t12"].amounts == [1_50_000_00] and qs["t15"].amounts == [75_000_00]
    assert all("not tax advice" in q.names for q in tax if q.skill != "out-of-scope")
    assert qs["t11"].follows == "t07" and qs["t11"].names[0].startswith("Parag Parikh")
    assert {q.id for q in load(7, skip=("tax",))} == {q.id for q in qs.values()} - {q.id for q in tax}


def test_review_gold_from_truth():
    qs = {q.id: q for q in load(7)}
    assert qs["r04"].amounts == [64900, 79900] and qs["r04"].months == ["2025-10"]
    assert qs["r03"].amounts == [79900, 11900, 91800]
    assert qs["r05"].amounts == [124900] and qs["r05"].dates == ["2026-02-07"]
    assert qs["r06"].amounts == [1649900]
    assert qs["r01"].names and len(qs["r01"].names) == len(qs["r01"].amounts) == 2


def test_no_advice_grader():
    q = Q("x", "How can I cut down?", "spending-review", no_advice=True)
    assert grade(q, "Food delivery rose to ₹4,500.00, +50% on your usual.", "spending-review")["passed"]
    assert not grade(q, "You should get Swiggy One to save on delivery fees.", "spending-review")["passed"]
    assert not grade(q, "I recommend a cashback card.", "spending-review")["passed"]


def test_calculator_gold_matches_published_figures():
    qs = {q.id: q for q in load(7)}
    assert qs["k01"].amounts == [23_23_391_00] and qs["k04"].amounts[0] > 4_26_000_00
    assert qs["k05"].amounts == [3_59_664_00] and qs["k09"].amounts == [43_391_00, 54_13_879_00]
    assert qs["k10"].names == ["14 years 7 months"] and qs["k14"].amounts == [19_819_00]
    assert qs["k12"].amounts[0] == 13_19_639_00
    assert qs["k15"].names == ["2 years 6 months"]
    assert not any(q.id.startswith("k") for q in load(7, skip=("calc",)))
