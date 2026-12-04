"""The documents-qa skill with fakes."""

from __future__ import annotations

import json

from ai.agent import router, skills
from ai.agent.mcp_tools import ToolOutcome, summarise
from ai.llm import LLMConfig, LLMReply
from ai.tests.test_agent_chat import FakeStream, answer, call, collect, request, route_to, run, tool_turn

FOUND = {"found": True, "best_score": 0.97, "threshold": 0.3, "evidence_id": "e_9", "results": [
    {"document_id": 3, "title": "Leave and Licence Agreement", "collection": "personal", "doc_type": "agreement",
     "tax_year": None, "section_path": "Leave and Licence Agreement > 3. Security deposit", "page": None,
     "chunk_id": 12, "citation": '"Leave and Licence Agreement", Leave and Licence Agreement > 3. Security deposit',
     "text": "3. Security deposit\nThe Licensee has paid an interest-free refundable security deposit of Rs 84,000, "
             "equal to three months' rent. The Licensor shall refund it within 30 days of the Licensee vacating.",
     "snippet": "…", "rrf_score": 0.0328, "rerank_score": 0.97}],
    "timings_ms": {"total": 900}}
NOT_FOUND = {"found": False, "best_score": 0.02, "threshold": 0.3, "results": [], "evidence_id": "e_10",
             "note": "not found in your documents"}


class DocTools:
    def __init__(self, result: dict):
        self.result, self.calls, self.offered = result, [], []

    def specs(self, allowed=None):
        self.offered.append(list(allowed or []))
        return [{"type": "function", "function": {"name": n, "description": "", "parameters": {"type": "object"}}}
                for n in (allowed or [])]

    async def call(self, name, args, call_id):
        self.calls.append((name, args))
        return ToolOutcome(name, json.dumps(self.result), self.result, self.result.get("evidence_id"),
                           summarise(name, self.result, None))


def test_skill_loads_with_search_docs_only():
    s = skills.load_all()["documents-qa"]
    assert s.tools == ("search_docs",) and s.disclaimer is None and not s.thinking
    assert "Not found in your documents." in s.body and "Never totals" in s.body


def test_router_offers_documents_qa():
    seen = {}

    def chat(cfg, msgs, schema, max_tokens=40):
        seen["enum"], seen["system"] = schema["properties"]["skill"]["enum"], msgs[0]["content"]
        return LLMReply({"skill": "documents-qa", "thinking": False}, "", "fake", 1, 1, 1)

    r = router.route("when do I get my rent deposit back", None, LLMConfig(base_url="http://x/v1", model="m"), chat)
    assert r.skill == "documents-qa" and "documents-qa" in seen["enum"]
    assert '"when will I get my rent deposit back" → documents-qa' in seen["system"]
    assert '"how much rent did I pay last month" → spending-questions' in seen["system"]


def test_cited_answer_with_document_amounts_passes():
    box = DocTools(FOUND)
    text = ("Your ₹84,000 deposit is refunded within 30 days of vacating (\"Leave and Licence Agreement\", "
            "3. Security deposit).")
    stream = FakeStream(tool_turn(call("search_docs", {"query": "security deposit refund",
                                                       "collections": ["personal"]})), answer(text))
    events = run(collect(request("When do I get my rent deposit back?"), stream, route_to("documents-qa"), box))
    final = events[-1]
    assert final["type"] == "final" and final["answer"] == text and "unverified_numbers" not in final
    assert final["evidence_ids"] == ["e_9"] and box.offered[0] == ["search_docs"]
    result = next(e for e in events if e["type"] == "tool_result")
    assert result["summary"] == "1 document section"
    assert len(stream.requests) == 2  # no repair round


def test_not_found_result():
    box = DocTools(NOT_FOUND)
    text = "Not found in your documents. You could upload your car insurance policy and ask again."
    stream = FakeStream(tool_turn(call("search_docs", {"query": "car insurance no claim bonus"})), answer(text))
    events = run(collect(request("What no-claim bonus does my car insurance give?"), stream,
                         route_to("documents-qa"), box))
    assert events[-1]["answer"] == text
    assert next(e for e in events if e["type"] == "tool_result")["summary"] == "not found in documents"


def test_an_invented_amount_is_still_flagged():
    box = DocTools(FOUND)
    wrong = "The deposit is ₹90,000, refunded within 30 days."
    stream = FakeStream(tool_turn(call("search_docs", {"query": "deposit"})), answer(wrong), answer(wrong))
    final = run(collect(request("How much is my rent deposit?"), stream, route_to("documents-qa"), box))[-1]
    assert final["unverified_numbers"] == ["₹90,000"]


def test_grouped_document_figures_read_as_rupees():
    from ai.agent import numbers

    doc = json.dumps({"results": [{"text": "A rebate of up to Rs 60,000 when income is up to 12,00,000."}]})
    assert numbers.unverified("No tax up to ₹12,00,000 (rebate ₹60,000).", [doc]) == []
    assert numbers.unverified("No tax up to ₹12,50,000.", [doc]) == ["₹12,50,000"]


def test_comparing_a_document_with_payments_has_both_kinds_of_tools():
    known = skills.load_all()
    assert {"search_docs", "spend_summary", "search_transactions"} <= set(known["documents-and-payments"].tools)
    assert "document_ids" in known["documents-and-payments"].body  # the second search reads the agreement's dates
    assert "spend_summary" not in known["documents-qa"].tools
