"""The chat run end to end with fakes."""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager

import pytest
from fastapi.testclient import TestClient

import ai.agent.router as router_module
import ai.agent.service as service_module
from ai.agent import skills, versions
from ai.agent.llm_stream import AssistantTurn
from ai.agent.mcp_tools import ToolOutcome, summarise
from ai.agent.schemas import AgentError, ChatLLMConfig, ChatRequest, MCPConfig
from ai.errors import WorkerError
from ai.agent.service import run_chat
from ai.llm import LLMReply

RESULT = {"evidence_id": "e_1", "rows": [{"key": "Food delivery", "amount_paise": 1234500, "amount": "₹12,345.00",
                                          "count": 23}], "total_paise": 1234500, "total": "₹12,345.00", "count": 23}


@pytest.fixture(autouse=True)
def agent_db(tmp_path, monkeypatch):
    monkeypatch.setenv("PFA_AGENT_DB", str(tmp_path / "agent.db"))


def call(name="spend_summary", args=None, cid="t1") -> dict:
    return {"id": cid, "type": "function", "function": {"name": name, "arguments": json.dumps(args or {"group_by": "category"})}}


class FakeStream:
    """Returns the scripted AssistantTurns in order and records each request."""

    def __init__(self, *turns: AssistantTurn | Exception, delay: float = 0):
        self.turns, self.requests, self.delay = list(turns), [], delay

    async def __call__(self, cfg, messages, *, tools=None, tool_choice="auto", thinking=False, timeout_s=None,
                       on_token=None):
        self.requests.append({"messages": messages, "tools": tools, "thinking": thinking})
        if self.delay:
            await asyncio.sleep(self.delay)
        t = self.turns.pop(0)
        if isinstance(t, Exception):
            raise t
        if on_token and t.content:
            for word in t.content.split(" "):
                on_token(word + " ")
        return t


def answer(text: str) -> AssistantTurn:
    return AssistantTurn(content=text, model="fake", prompt_tokens=100, completion_tokens=20, ttft_ms=50, total_ms=200,
                         cache_tokens=60)


def tool_turn(*calls: dict) -> AssistantTurn:
    return AssistantTurn(tool_calls=list(calls), model="fake", prompt_tokens=90, completion_tokens=15, total_ms=150)


def route_to(skill: str, thinking: bool = False):
    def chat(cfg, msgs, schema, max_tokens=40):
        return LLMReply({"skill": skill, "thinking": thinking}, "", "fake", 500, 10, 80)
    return chat


class FakeTools:
    def __init__(self, result: dict | None = None):
        self.result, self.calls = result or RESULT, []

    def specs(self, allowed=None):
        return [{"type": "function", "function": {"name": n, "description": "", "parameters": {"type": "object"}}}
                for n in (allowed or ["spend_summary"])]

    async def call(self, name, args, call_id):
        self.calls.append((name, args))
        text = json.dumps(self.result, ensure_ascii=False)
        return ToolOutcome(name, text, self.result, self.result.get("evidence_id"),
                           summarise(name, self.result, None))


def opener(box):
    @asynccontextmanager
    async def open_(cfg):
        yield box
    return open_


def request(message="How much on food delivery in March?", conv="c1", **kw) -> ChatRequest:
    return ChatRequest(conversation_id=conv, message=message, today="2026-03-31",
                       llm=ChatLLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm"),
                       mcp=MCPConfig(url="http://127.0.0.1:1/mcp", headers={"x-pfa-conversation": conv}), **kw)


async def collect(req, stream, router_chat, box=None) -> list[dict]:
    return [e async for e in run_chat(req, stream=stream, router_chat=router_chat, tools=opener(box or FakeTools()))]


def run(coro):
    return asyncio.run(coro)


def test_tool_question_streams_events_in_order():
    stream = FakeStream(tool_turn(call()), answer("You spent ₹12,345.00 on food delivery (23 orders)."))
    box = FakeTools()
    events = run(collect(request(), stream, route_to("spending-questions"), box))
    types = [e["type"] for e in events]
    assert types[0] == "status" and types[-1] == "final" and types.count("final") == 1 and "error" not in types
    assert types.index("route") < types.index("tool_call") < types.index("tool_result") < types.index("token")
    route = next(e for e in events if e["type"] == "route")  # which skill and prompt text answered
    assert route["skill_version"] == skills.load_all()["spending-questions"].version
    assert route["prompts_version"] == versions.prompts_version()
    final = events[-1]
    assert final == {"type": "final", "answer": "You spent ₹12,345.00 on food delivery (23 orders).",
                     "evidence_ids": ["e_1"], "skill": "spending-questions", "model": "fake", "thinking": False,
                     "budget_exhausted": False, "data_left_laptop": False}
    result = next(e for e in events if e["type"] == "tool_result")
    assert result == {"type": "tool_result", "id": "t1", "name": "spend_summary", "evidence_id": "e_1",
                      "summary": "23 transactions, total ₹12,345.00"}
    traces = [e for e in events if e["type"] == "trace"]
    assert [t["step"] for t in traces] == ["router", "agent", "agent"] and traces[-1]["cache_tokens"] == 60
    assert box.calls == [("spend_summary", {"group_by": "category"})]
    assert [t["function"]["name"] for t in stream.requests[0]["tools"]] == list(
        service_module.graph.skills.load_all()["spending-questions"].tools)


def test_conversation_resumes_from_the_checkpoint_with_short_tool_results():
    run(collect(request(), FakeStream(tool_turn(call()), answer("₹12,345.00 in March.")),
                route_to("spending-questions")))
    stream = FakeStream(answer("That was all food delivery."))
    run(collect(request("and was that all food delivery?"), stream, route_to("spending-questions")))
    sent = stream.requests[0]["messages"]
    roles = [m["role"] for m in sent]
    assert roles == ["system", "user", "assistant", "tool", "assistant", "user"]
    tool = json.loads(sent[3]["content"])
    assert tool == {"summary": "23 transactions, total ₹12,345.00", "evidence_id": "e_1"}  # not the full rows
    other = FakeStream(answer("Hello."))
    run(collect(request("hi", conv="c2"), other, route_to("out-of-scope")))
    assert [m["role"] for m in other.requests[0]["messages"]] == ["system", "user"]  # conversations are separate


def test_a_wrong_number_is_repaired_once():
    stream = FakeStream(tool_turn(call()), answer("About ₹12,000 on food."), answer("Exactly ₹12,345.00 on food."))
    events = run(collect(request(), stream, route_to("spending-questions")))
    assert events[-1]["answer"] == "Exactly ₹12,345.00 on food." and "unverified_numbers" not in events[-1]
    assert "₹12,000" in stream.requests[2]["messages"][-1]["content"]
    nxt = FakeStream(answer("ok"))
    run(collect(request("thanks"), nxt, route_to("out-of-scope")))
    history = " ".join(str(m.get("content")) for m in nxt.requests[0]["messages"])
    assert "About ₹12,000" not in history and "Check your answer" not in history  # repair dropped from history


def test_a_number_that_stays_wrong_is_flagged():
    stream = FakeStream(tool_turn(call()), answer("About ₹12,000."), answer("Still about ₹12,000."))
    final = run(collect(request(), stream, route_to("spending-questions")))[-1]
    assert final["unverified_numbers"] == ["₹12,000"] and final["answer"] == "Still about ₹12,000."


def test_tool_budget_forces_an_answer():
    stream = FakeStream(tool_turn(call(cid="t1")), tool_turn(call(cid="t2"), call(cid="t3")),
                        answer("₹12,345.00 so far; I couldn't check the rest."))
    box = FakeTools()
    events = run(collect(request(budget={"tool_calls": 2, "seconds": 60}), stream, route_to("spending-questions"), box))
    assert len(box.calls) == 2 and events[-1]["budget_exhausted"] is True
    last = stream.requests[-1]
    assert last["tools"] is None and "budget for this question is used up" in last["messages"][-1]["content"]


def test_time_budget_forces_an_answer_without_tools():
    stream = FakeStream(answer("I ran out of time before checking."), delay=0)
    req = request(budget={"tool_calls": 6, "seconds": 0.001})
    events = run(collect(req, stream, route_to("spending-questions")))
    assert events[-1]["budget_exhausted"] is True and stream.requests[0]["tools"] is None


def test_thinking_from_the_router_or_the_request():
    stream = FakeStream(answer("ok"))
    events = run(collect(request(thinking=True), stream, route_to("spending-questions", thinking=False)))
    assert next(e for e in events if e["type"] == "route")["thinking"] is True and stream.requests[0]["thinking"]
    stream = FakeStream(answer("ok"))
    events = run(collect(request(), stream, route_to("free-sql")))  # the skill's default
    assert events[-1]["thinking"] is True


def test_model_failure_ends_with_one_error():
    stream = FakeStream(AgentError("llm_unavailable", "can't reach the model endpoint"))
    events = run(collect(request(), stream, route_to("spending-questions")))
    assert events[-1] == {"type": "error", "code": "llm_unavailable", "message": "can't reach the model endpoint"}
    assert not [e for e in events if e["type"] == "final"]


def test_a_dead_model_server_says_so_already_at_routing():
    def dead(*_, **__):
        raise WorkerError("llm_unavailable", "can't reach the model")
    events = run(collect(request(), FakeStream(), dead))
    assert events[-1] == {"type": "error", "code": "llm_unavailable", "message": "can't reach the model"}


def test_unreachable_tools_end_with_mcp_unavailable():
    req = request()
    events = run(_collect_real(req))
    assert events == [{"type": "error", "code": "mcp_unavailable",
                       "message": "can't reach the finance tools (MCP server)"}]


async def _collect_real(req):
    return [e async for e in run_chat(req, stream=FakeStream(), router_chat=route_to("spending-questions"))]


def test_closing_the_stream_cancels_the_run():
    async def go():
        stream = FakeStream(answer("late"), delay=30)
        gen = run_chat(request(), stream=stream, router_chat=route_to("spending-questions"), tools=opener(FakeTools()))
        first = await gen.__anext__()
        await asyncio.wait_for(gen.aclose(), timeout=5)  # must not wait for the 30 s model call
        return first
    assert run(go())["type"] == "status"


def test_real_mcp_client_sends_the_evidence_headers():
    from evals.chat.fake_mcp import FakeMCPServer

    srv = FakeMCPServer().start()
    try:
        req = request().model_copy(update={"mcp": request().mcp.model_copy(update={
            "url": srv.url, "headers": {"x-pfa-conversation": "c9", "x-pfa-message": "m9"}})})
        stream = FakeStream(tool_turn(call(args={"group_by": "category", "categories": ["Food delivery"]})),
                            answer("You spent ₹12,345.00 on food delivery."))
        events = [e for e in run(_collect_with(req, stream))]
        assert events[-1]["type"] == "final" and events[-1]["evidence_ids"] == ["e_0001"]
        assert srv.calls[0]["headers"] == {"x-pfa-conversation": "c9", "x-pfa-message": "m9"}
    finally:
        srv.stop()


async def _collect_with(req, stream):
    return [e async for e in run_chat(req, stream=stream, router_chat=route_to("spending-questions"))]


def test_chat_route_streams_ndjson(monkeypatch):
    from ai.worker import app

    monkeypatch.setattr(service_module, "stream_chat", FakeStream(answer("Not something I can help with.")))
    monkeypatch.setattr(router_module, "chat_json", route_to("out-of-scope"))
    monkeypatch.setattr(service_module, "open_toolbox", opener(FakeTools()))
    client = TestClient(app, base_url="http://127.0.0.1")
    body = json.loads(request().model_dump_json())
    with client.stream("POST", "/chat", json=body) as r:
        assert r.status_code == 200 and r.headers["content-type"].startswith("application/x-ndjson")
        events = [json.loads(line) for line in r.iter_lines() if line]
    assert events[-1]["type"] == "final" and events[-1]["skill"] == "out-of-scope"
    bad = client.post("/chat", json={**body, "message": ""})
    assert bad.status_code == 400 and bad.json()["code"] == "bad_request"
