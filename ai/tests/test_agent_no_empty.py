"""There is always an answer: an empty reply is retried once, then code writes one from the tool results."""

from __future__ import annotations

import asyncio

import ai.agent.service as service_module
from ai.agent import prompts
from ai.tests.test_agent_chat import (FakeStream, FakeTools, agent_db, answer, call, collect,  # noqa: F401 (fixture)
                                      request, route_to, run, tool_turn)


def test_an_empty_reply_is_retried_once_without_thinking():
    stream = FakeStream(tool_turn(call()), answer(""), answer("You spent ₹12,345.00 on food delivery."))
    events = run(collect(request(), stream, route_to("spending-questions", thinking=True)))
    final = events[-1]
    assert final["type"] == "final" and final["answer"] == "You spent ₹12,345.00 on food delivery."
    assert [r["thinking"] for r in stream.requests] == [True, True, False]
    assert stream.requests[2]["tools"] is None and stream.requests[2]["messages"][-1]["content"] == prompts.EMPTY


def test_two_empty_replies_give_a_code_written_answer_from_the_tool_summaries():
    stream = FakeStream(tool_turn(call()), answer(""), answer("  "))
    events = run(collect(request(), stream, route_to("spending-questions")))
    final = events[-1]
    assert final["type"] == "final" and "What the tools found" in final["answer"]
    assert "spend_summary: 23 transactions, total ₹12,345.00" in final["answer"]
    assert "unverified_numbers" not in final  # the figures come from the tool results
    # the next question sees a clean history: the fallback answer, no empty replies or internal prompts
    stream2 = FakeStream(answer("Yes."))
    run(collect(request("And in April?"), stream2, route_to("spending-questions")))
    history = stream2.requests[0]["messages"]
    assert not any(m["role"] == "assistant" and not m.get("content") and not m.get("tool_calls") for m in history)
    assert any(m["role"] == "assistant" and "What the tools found" in (m.get("content") or "") for m in history)
    assert prompts.EMPTY not in [m.get("content") for m in history]


def test_the_forced_answer_after_the_tool_budget_is_written_without_thinking():
    stream = FakeStream(tool_turn(call()), tool_turn(call(cid="t2")), answer("Total ₹12,345.00."))
    events = run(collect(request(budget={"tool_calls": 2, "seconds": 60}), stream,
                         route_to("spending-questions", thinking=True)))
    assert events[-1]["answer"] == "Total ₹12,345.00."
    assert [r["thinking"] for r in stream.requests] == [True, True, False]


class SlowAfterTools:
    """Asks for a tool at once, then takes far longer than the question's time limit to answer."""

    def __init__(self):
        self.n = 0

    async def __call__(self, cfg, messages, **kw):
        self.n += 1
        if self.n == 1:
            return tool_turn(call())
        await asyncio.sleep(10)
        return answer("too late")


def test_the_outer_time_limit_after_tools_gives_a_code_written_answer(monkeypatch):
    monkeypatch.setattr(service_module, "GRACE_S", 0)
    events = run(collect(request(budget={"tool_calls": 6, "seconds": 0.5}), SlowAfterTools(),
                         route_to("spending-questions")))
    final = events[-1]
    assert final["type"] == "final" and final["budget_exhausted"] is True
    assert "it took too long" in final["answer"] and "total ₹12,345.00" in final["answer"]
    # the conversation goes on from a finished turn
    stream = FakeStream(answer("Sure."))
    assert run(collect(request("Thanks"), stream, route_to("spending-questions")))[-1]["answer"] == "Sure."


def test_the_outer_time_limit_before_any_tool_is_still_an_error(monkeypatch):
    monkeypatch.setattr(service_module, "GRACE_S", 0)
    events = run(collect(request(budget={"tool_calls": 6, "seconds": 0.3}), FakeStream(answer("late"), delay=5),
                         route_to("spending-questions")))
    assert events[-1] == {"type": "error", "code": "timeout", "message": "the question took too long to answer"}
