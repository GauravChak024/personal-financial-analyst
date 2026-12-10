"""Chat agent parts with no model: skills, the router's schema and fallbacks, the number check, prompts."""

from __future__ import annotations

import json

from ai.agent import numbers, prompts, router, skills
from ai.llm import LLMConfig, LLMOutputError, LLMReply

CFG = LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm")
TOOL_TEXT = json.dumps({"rows": [{"key": "Food delivery", "amount_paise": 1234500, "amount": "₹12,345.00", "count": 23},
                                 {"key": "Restaurants", "amount_paise": 845000, "amount": "₹8,450.00", "count": 6}],
                        "total": "₹20,795.00", "count": 29}, ensure_ascii=False)


def test_skills_load_with_tools_and_thinking():
    s = skills.load_all()
    assert set(s) == {"spending-questions", "transactions-lookup", "free-sql", "explain-app", "out-of-scope",
                      "tax-check", "capital-gains", "tax-rules-explainer", "documents-qa", "documents-and-payments", "spending-review",
                      "financial-calculators"}
    assert s["free-sql"].thinking and "run_sql" in s["free-sql"].tools
    assert s["explain-app"].tools == () and s["out-of-scope"].tools == ()
    assert all(sk.description and sk.body for sk in s.values())


def test_router_schema_is_the_skill_enum_and_sees_the_previous_exchange():
    seen = {}

    def chat(cfg, msgs, schema, max_tokens=40):
        seen.update(msgs=msgs, schema=schema)
        return LLMReply({"skill": "spending-questions", "thinking": False}, "", "llm", 500, 10, 300)

    r = router.route("and the month before?", ("fuel in March?", "₹4,300.00"), CFG, chat)
    assert r.skill == "spending-questions" and r.thinking is False
    assert seen["schema"]["properties"]["skill"]["enum"] == list(skills.load_all())
    assert "Previous question: fuel in March?" in seen["msgs"][1]["content"]
    assert "<message>and the month before?</message>" in seen["msgs"][1]["content"]


def test_router_falls_back_to_out_of_scope():
    def broken(cfg, msgs, schema, max_tokens=40):
        raise LLMOutputError("bad json")

    assert router.route("hi", None, CFG, broken).skill == "out-of-scope"
    odd = lambda *a, **k: LLMReply({"skill": "nonsense", "thinking": True}, "", "llm", 1, 1, 1)  # noqa: E731
    r = router.route("hi", None, CFG, odd)
    assert r.skill == "out-of-scope" and r.thinking is False


def test_numbers_exact_sums_and_counts_pass():
    ok = "You spent ₹20,795.00: food delivery ₹12,345.00 (23 orders) and restaurants ₹8,450 (6 visits), 29 transactions."
    assert numbers.unverified(ok, [TOOL_TEXT]) == []
    assert numbers.unverified("Together ₹20,795.00 and ₹12,345.00 + ₹8,450.00", [TOOL_TEXT]) == []
    assert numbers.unverified("₹3,895.00 more on food delivery than restaurants", [TOOL_TEXT]) == []  # a difference


def test_numbers_rounded_or_invented_figures_are_flagged():
    bad = numbers.unverified("About ₹21,000, roughly Rs 12,346 on food, 31 transactions.", [TOOL_TEXT])
    assert bad == ["₹21,000", "Rs 12,346", "31 transactions"]
    assert numbers.unverified("₹500.00 spent", []) == ["₹500.00"]
    assert numbers.unverified("In FY 2025-26, on 12 Mar 2026, 1 charge.", []) == []  # dates and 1 aren't checked


def test_paise_integers_in_sql_rows_verify_rupee_amounts():
    rows = json.dumps({"columns": ["month", "out_paise"], "rows": [["2026-02", 1200000]]})
    assert numbers.unverified("February: ₹12,000.00.", [rows]) == []


def test_amounts_from_the_question_pass_but_others_do_not():
    q = "List my card transactions above 2000 rupees"
    assert numbers.unverified("Charges above ₹2,000.00:", [], q) == []
    assert numbers.unverified("Charges above ₹200,000:", [], q) == ["₹200,000"]  # paise read as rupees


def test_system_prompt_keeps_the_stable_part_first():
    sk = skills.load_all()["spending-questions"]
    a = prompts.system(sk, "2026-03-31", 6, True)
    b = prompts.system(sk, "2026-04-01", 6, True)
    common = len(next(i for i, (x, y) in enumerate(zip(a, b)) if x != y) * "x")
    assert a.startswith(prompts.RULES) and common > len(prompts.RULES) + len(sk.body)
    assert "financial year 2025-26" in a and "financial year 2026-27" in b
    assert "at most 6 tools" in a and "tools" not in prompts.system(sk, "2026-03-31", 6, False).split("\n")[-1]


def test_context_keeps_everything_since_the_last_compaction_and_strips_bookkeeping():
    msgs = []
    for i in range(8):
        msgs += [{"role": "user", "content": f"q{i}"},
                 {"role": "tool", "tool_call_id": f"t{i}", "content": "{}", "summary": "s", "evidence_id": "e"},
                 {"role": "assistant", "content": f"a{i}"}]
    msgs.append({"role": "user", "content": "repair", "internal": True})
    ctx = prompts.context(msgs)
    assert ctx[0] == {"role": "user", "content": "q0"} and len([m for m in ctx if m["role"] == "user"]) == 9
    assert all("summary" not in m and "internal" not in m for m in ctx)


def test_decimal_paise_from_sql_averages_verify():
    rows = '{"columns": ["avg_paise", "total_paise"], "rows": [[415833.3333333333, 4990000.0]]}'
    assert numbers.unverified("Average ₹4,158.33 a month, ₹49,900.00 in all.", [rows]) == []
