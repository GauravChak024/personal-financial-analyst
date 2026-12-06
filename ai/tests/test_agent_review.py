"""The spending-review skill with fakes."""

from __future__ import annotations

import json

from ai.agent import router, skills
from ai.agent.mcp_tools import ToolOutcome, summarise
from ai.llm import LLMConfig, LLMReply
from ai.tests.test_agent_chat import FakeStream, answer, call, collect, request, route_to, run, tool_turn

SUBSCRIPTIONS = {"evidence_id": "e_s", "as_of": "2026-03-31", "subscriptions_monthly_paise": 91800,
                 "subscriptions_monthly": "₹918.00", "recurring_monthly_paise": 5135000, "recurring_monthly": "₹51,350.00",
                 "rows": [{"merchant": "NETFLIX COM MUMBAI", "kind": "subscription", "category": "Subscriptions",
                           "interval": "monthly", "typical_paise": 79900, "typical": "₹799.00", "monthly_paise": 79900,
                           "monthly": "₹799.00", "charges": 12, "last_date": "2026-03-12",
                           "next_expected": "2026-04-12", "active": True,
                           "price_rise": {"from_paise": 64900, "from": "₹649.00", "to_paise": 79900, "to": "₹799.00",
                                          "month": "2025-10", "date": "2025-10-12"},
                           "evidence_txn_ids": [77, 82]},
                          {"merchant": "SPOTIFY INDIA MUMBAI", "kind": "subscription", "interval": "monthly",
                           "typical_paise": 11900, "typical": "₹119.00", "monthly": "₹119.00", "charges": 12,
                           "active": True, "price_rise": None}],
                 "possibly_yearly": [{"merchant": "AMAZON PRIME MEMBERSHIP", "typical": "₹1,499.00",
                                      "note": "One charge in the data: a year of statements cannot prove a yearly cycle."}]}
REVIEW = {"evidence_id": "e_r", "period": "2026-04", "compared_with": {"from": "2026-01", "to": "2026-03", "months": 3},
          "total": "₹18,200.00", "observations": [
              {"category": "Food delivery", "amount": "₹4,500.00", "average": "₹3,000.00", "change": "+₹1,500.00",
               "change_pct": 50, "text": "Food delivery: ₹4,500.00 in 2026-04 vs an average of ₹3,000.00 over the "
                                         "previous 3 months (+₹1,500.00, +50%)", "evidence_txn_ids": [4]}],
          "rows": [], "new_merchants": [], "subscriptions": {"monthly": "₹918.00", "active": ["NETFLIX COM MUMBAI"]}}
ANOMALIES = {"evidence_id": "e_a", "duplicates": 1, "unusual_amounts": 0, "rows": [
    {"type": "duplicate", "merchant": "SOCIAL BANDRA MUMBAI", "date": "2026-02-07", "amount_paise": 124900,
     "amount": "₹1,249.00", "count": 2, "reason": "2 charges of ₹1,249.00 at SOCIAL BANDRA MUMBAI within 2 days",
     "evidence_txn_ids": [150, 151]}]}


class InsightTools:
    def __init__(self, result: dict):
        self.result, self.calls, self.offered = result, [], []

    def specs(self, allowed=None):
        self.offered.append(list(allowed or []))
        return [{"type": "function", "function": {"name": n, "description": "", "parameters": {"type": "object"}}}
                for n in (allowed or [])]

    async def call(self, name, args, call_id):
        self.calls.append((name, args))
        return ToolOutcome(name, json.dumps(self.result, ensure_ascii=False), self.result,
                           self.result.get("evidence_id"), summarise(name, self.result, None))


def ask(result: dict, tool: str, question: str, *texts: str) -> tuple[list[dict], InsightTools, FakeStream]:
    box = InsightTools(result)
    stream = FakeStream(tool_turn(call(tool, {})), *(answer(t) for t in texts))
    return run(collect(request(question), stream, route_to("spending-review"), box)), box, stream


def test_skill_loads_with_the_insight_tools_and_no_advice_rule():
    s = skills.load_all()["spending-review"]
    assert s.tools[:3] == ("spending_review", "subscriptions", "anomalies") and not s.thinking and s.disclaimer is None
    assert "never name a product, fund, card, app, brand or bank" in s.body


def test_router_offers_spending_review():
    seen = {}

    def chat(cfg, msgs, schema, max_tokens=40):
        seen["enum"], seen["system"] = schema["properties"]["skill"]["enum"], msgs[0]["content"]
        return LLMReply({"skill": "spending-review", "thinking": False}, "", "fake", 1, 1, 1)

    r = router.route("am I spending more than usual?", None, LLMConfig(base_url="http://x/v1", model="m"), chat)
    assert r.skill == "spending-review" and "spending-review" in seen["enum"]
    assert '"was I charged twice for anything" → spending-review' in seen["system"]
    assert '"which credit card should I get to save on food" → out-of-scope' in seen["system"]


def test_price_rise_answer_passes_the_number_check():
    text = ("Netflix went up from ₹649 to ₹799 a month in Oct 2025; Spotify stayed at ₹119.00. Your subscriptions "
            "cost ₹918.00 a month. Amazon Prime (₹1,499.00) was charged once, so it may be yearly.")
    events, box, stream = ask(SUBSCRIPTIONS, "subscriptions", "Did any subscription get more expensive?", text)
    final = events[-1]
    assert final["type"] == "final" and final["answer"] == text and "unverified_numbers" not in final
    assert final["evidence_ids"] == ["e_s"] and box.offered[0][:3] == ["spending_review", "subscriptions", "anomalies"]
    assert len(stream.requests) == 2  # no repair round


def test_review_observation_with_signed_change_passes():
    text = ("April 2026 vs your Jan–Mar average: food delivery was ₹4,500.00 against ₹3,000.00 (+₹1,500.00, +50%). "
            "Subscriptions cost ₹918.00 a month.")
    final = ask(REVIEW, "spending_review", "Review my spending", text)[0][-1]
    assert final["answer"] == text and "unverified_numbers" not in final


def test_duplicate_answer_counts_and_amount_pass():
    text = "Possibly: 2 charges of ₹1,249.00 at Social Bandra on 7 Feb 2026, worth checking with your bank."
    final = ask(ANOMALIES, "anomalies", "Was I charged twice for anything?", text)[0][-1]
    assert final["answer"] == text and "unverified_numbers" not in final


def test_an_invented_amount_is_flagged():
    wrong = "Netflix went up from ₹649.00 to ₹849.00."
    final = ask(SUBSCRIPTIONS, "subscriptions", "Did Netflix get dearer?", wrong, wrong)[0][-1]
    assert final["unverified_numbers"] == ["₹849.00"]
