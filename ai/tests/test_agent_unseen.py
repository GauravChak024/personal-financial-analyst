"""Turns answered from Node's cache."""

from __future__ import annotations

from ai.tests.test_agent_chat import FakeStream, answer, collect, request, route_to, run

TURN = {"question": "What was food in March?", "answer": "₹12,345.00.",
        "tools": [{"name": "spend_summary", "args": {"from": "2026-03-01"}, "summary": "total ₹12,345.00", "evidence_id": "e_1"}]}


def test_a_cached_turn_becomes_history_for_the_follow_up_once():
    stream = FakeStream(answer("Less."), answer("Yes."))
    run(collect(request("And in April?", unseen=[TURN]), stream, route_to("spending-questions")))
    history = stream.requests[0]["messages"]
    assert [m["role"] for m in history] == ["system", "user", "assistant", "tool", "assistant", "user"]
    assert history[1]["content"] == TURN["question"] and history[4]["content"] == TURN["answer"]
    assert history[2]["tool_calls"][0]["id"] == history[3]["tool_call_id"] and "₹12,345.00" in history[3]["content"]
    run(collect(request("Sure?", unseen=[TURN]), stream, route_to("spending-questions")))
    assert [m.get("content") for m in stream.requests[1]["messages"]].count(TURN["question"]) == 1
