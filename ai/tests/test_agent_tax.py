"""The tax skills with fakes."""

from __future__ import annotations

import json

import pytest

from ai.agent import numbers, router, skills
from ai.agent.mcp_tools import ToolOutcome
from ai.llm import LLMConfig, LLMReply
from ai.tests.test_agent_chat import FakeStream, answer, call, collect, request, route_to, run, tool_turn

LABEL = "Estimate from the rules pack, to verify: not tax advice."
TAX_CHECK = {"estimate": True, "pack_version": "2025-26@abc123", "label": LABEL, "tax_year": "2025-26",
             "regime": "new", "lower": "new", "saving_with_lower": "₹48,210.00", "total_tax": "₹3,05,070.00",
             "paid": "₹2,92,500.00", "payable": "₹12,570.00", "refund": "₹0.00",
             "inputs": [{"field": "salary.gross", "amount": "₹24,00,000.00", "source": "form16"}]}
RULES = {"estimate": True, "pack_version": "2025-26@abc123", "label": LABEL, "tax_year": "2025-26", "topic": "slabs",
         "new": {"slabs": [{"upto": 400000, "rate_pct": 0}, {"upto": 800000, "rate_pct": 5}, {"upto": None, "rate_pct": 30}],
                 "standard_deduction_salary": 75000}}
GAINS = {"estimate": True, "pack_version": "2025-26@abc123", "label": LABEL, "tax_year": "2025-26", "group_by": "head",
         "rows": [{"key": "stcg_111a", "net": "₹5,413.94", "net_paise": 541394},
                  {"key": "ltcg_112a", "net": "₹1,59,030.33", "net_paise": 15903033}],
         "exemption_112a": "₹1,25,000.00"}


class TaxTools:
    def __init__(self, results: dict[str, dict]):
        self.results, self.calls, self.offered = results, [], []

    def specs(self, allowed=None):
        self.offered.append(list(allowed or []))
        return [{"type": "function", "function": {"name": n, "description": "", "parameters": {"type": "object"}}}
                for n in (allowed or [])]

    async def call(self, name, args, call_id):
        self.calls.append((name, args))
        result = self.results[name]
        return ToolOutcome(name, json.dumps(result, ensure_ascii=False), result, None, f"{name} ok")


def test_tax_skills_load_with_tools_and_the_label():
    known = skills.load_all()
    assert known["tax-check"].tools == ("tax_check", "tax_calc", "get_rules")
    assert known["capital-gains"].tools == ("capital_gains", "get_rules")
    assert known["tax-rules-explainer"].tools == ("get_rules",)
    for name in ("tax-check", "capital-gains", "tax-rules-explainer"):
        assert known[name].disclaimer == LABEL and LABEL in known[name].body
    assert known["spending-questions"].disclaimer is None


def test_a_change_to_the_users_own_tax_goes_through_tax_check():
    body = skills.load_all()["tax-check"].body
    assert "`what_if`" in body and "2900000" not in body  # an example salary was once copied into a real answer


def test_the_router_can_pick_the_tax_skills():
    seen = {}

    def chat(cfg, msgs, schema, max_tokens=40):
        seen["enum"], seen["system"] = schema["properties"]["skill"]["enum"], msgs[0]["content"]
        return LLMReply({"skill": "capital-gains", "thinking": False}, "", "fake", 1, 1, 1)

    r = router.route("what are my capital gains this year", None, LLMConfig(base_url="http://x/v1", model="m"), chat)
    assert r.skill == "capital-gains"
    assert {"tax-check", "capital-gains", "tax-rules-explainer"} <= set(seen["enum"])
    assert "tax-saving investments" in seen["system"] and '"what is the 80C limit" → tax-rules-explainer' in seen["system"]


def test_tax_check_answer_gets_the_label_in_code():
    box = TaxTools({"tax_check": TAX_CHECK})
    stream = FakeStream(tool_turn(call("tax_check", {"year": "2025-26"})),
                        answer("For 2025-26 you owe ₹12,570.00 more: tax ₹3,05,070.00 less TDS ₹2,92,500.00."))
    events = run(collect(request("How much tax do I still owe for 2025-26?"), stream, route_to("tax-check"), box))
    final = events[-1]
    assert final["type"] == "final" and final["skill"] == "tax-check"
    assert final["answer"].endswith(LABEL) and "unverified_numbers" not in final
    assert box.calls == [("tax_check", {"year": "2025-26"})]
    assert box.offered[0] == ["tax_check", "tax_calc", "get_rules"]  # only the skill's tools reach the model


def test_the_label_is_not_added_twice():
    box = TaxTools({"capital_gains": GAINS})
    text = ("In 2025-26: ₹5,413.94 short-term (111A) and ₹1,59,030.33 long-term (112A), ₹1,25,000.00 exempt. "
            "Estimate from the rules pack, to verify — not tax advice.")
    stream = FakeStream(tool_turn(call("capital_gains", {"year": "2025-26", "group_by": "head"})), answer(text))
    final = run(collect(request("What are my capital gains?"), stream, route_to("capital-gains"), box))[-1]
    assert final["answer"] == text


def test_rules_pack_rupees_pass_the_number_check():
    box = TaxTools({"get_rules": RULES})
    text = "New regime: up to ₹4,00,000 at 0%, ₹4,00,000–₹8,00,000 at 5%, standard deduction ₹75,000."
    stream = FakeStream(tool_turn(call("get_rules", {"year": "2025-26", "topic": "slabs"})), answer(text))
    events = run(collect(request("What are the new regime slabs?"), stream, route_to("tax-rules-explainer"), box))
    assert "unverified_numbers" not in events[-1] and len(stream.requests) == 2  # no repair round


@pytest.mark.parametrize("estimate,flagged", [(True, []), (False, ["₹4,00,000"])])
def test_rupee_reading_only_for_estimate_results(estimate, flagged):
    tool = json.dumps({"estimate": estimate, "slabs": [{"upto": 400000}]})
    assert numbers.unverified("The first slab ends at ₹4,00,000.", [tool]) == flagged


def test_with_disclaimer():
    s = skills.load_all()["tax-check"]
    assert skills.with_disclaimer("Tax is ₹1.00.", s) == f"Tax is ₹1.00.\n\n{LABEL}"
    assert skills.with_disclaimer("", s) == ""
    assert skills.with_disclaimer("ok", skills.load_all()["explain-app"]) == "ok"
