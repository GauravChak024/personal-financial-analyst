"""The agent as a LangGraph graph.

    route → agent ⇄ tools → check → finish

check sends the answer back once if it holds a figure no tool returned. Each question has a budget of tool calls and
seconds; when it runs out, the model has to answer with what it has. There is always an answer: if the model returns
nothing twice, code writes one from the tool results.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime

from ai.agent import compaction, history, numbers, prompts, router, skills, versions
from ai.agent.llm_stream import AssistantTurn, is_local, stream_chat
from ai.agent.mcp_tools import ToolBox
from ai.agent.schemas import Budget, ChatLLMConfig, UnseenTurn
from ai.memory import chat_block
from ai.memory.schemas import MemoryFact

MAX_TOOL_CHARS = 12_000  # a tool result longer than this is cut for the model (Node already caps rows at 50)


class State(TypedDict):
    messages: list[dict]  # verbatim since the last compaction
    turn: dict
    summary: dict | None  # compacted older questions (ai/agent/compaction.py), None until the first compaction


@dataclass
class Ctx:
    llm: ChatLLMConfig
    budget: Budget
    today: str
    emit: Callable[[dict], None]
    toolbox: ToolBox | None = None
    stream: Callable[..., Any] = field(default=stream_chat)  # injectable for tests
    router_chat: Callable[..., Any] | None = None
    memory: list[MemoryFact] = field(default_factory=list)  # the user's confirmed facts
    unseen: list[UnseenTurn] = field(default_factory=list)  # turns answered from Node's cache


def new_turn(question: str, thinking: bool | None, budget: Budget) -> dict:
    now = time.time()
    return {"question": question, "thinking_forced": thinking, "skill": None, "thinking": False,
            "started": now, "deadline": now + budget.seconds, "tool_calls_used": 0, "evidence_ids": [],
            "tool_texts": [], "answer": "", "repairs": 0, "repair_from": None, "unverified": [],
            "budget_exhausted": False, "force_answer": False, "model": None, "tool_summaries": [],
            "empty_retries": 0}


# ── nodes ────────────────────────────────────────────────────────────────────
async def route_node(state: State, runtime: Runtime[Ctx]) -> dict:
    ctx = runtime.context
    turn = dict(state["turn"])
    msgs = list(state.get("messages") or []) or history.unseen_messages(ctx.unseen)
    ctx.emit({"type": "status", "text": "Routing"})
    r = await asyncio.to_thread(router.route, turn["question"], history.last_exchange(msgs), ctx.llm, ctx.router_chat)
    skill = skills.load_all()[r.skill]
    thinking = turn["thinking_forced"] if turn["thinking_forced"] is not None else (r.thinking or skill.thinking)
    turn.update(skill=r.skill, thinking=bool(thinking))
    if r.reply is not None:
        ctx.emit(_trace(ctx.llm, r.reply.model, r.reply.prompt_tokens, r.reply.completion_tokens, None, r.reply.ms,
                        None, 0, "ok", "router"))
    ctx.emit({"type": "route", "skill": r.skill, "thinking": turn["thinking"], "skill_version": skill.version,
              "prompts_version": versions.prompts_version()})
    msgs.append({"role": "user", "content": turn["question"]})
    return {"messages": msgs, "turn": turn}


async def agent_node(state: State, runtime: Runtime[Ctx]) -> dict:
    ctx = runtime.context
    turn = dict(state["turn"])
    msgs = list(state["messages"])
    skill = skills.load_all()[turn["skill"]]
    out_of_time = time.time() >= turn["deadline"]
    if out_of_time and skill.tools and not turn["force_answer"]:
        turn.update(force_answer=True, budget_exhausted=True)
    if turn["force_answer"] and turn["tool_calls_used"] and not turn.get("force_noted"):
        msgs.append({"role": "user", "content": prompts.FORCE, "internal": True})
        turn["force_noted"] = True
    use_tools = bool(skill.tools) and ctx.toolbox is not None and not turn["force_answer"]
    specs = ctx.toolbox.specs(list(skill.tools)) if use_tools and ctx.toolbox else None
    summary, recent = compaction.view(state.get("summary"), msgs)  # last WINDOW questions verbatim, older as lines
    system = prompts.system(skill, ctx.today, ctx.budget.tool_calls - turn["tool_calls_used"], bool(specs), ctx.memory,
                            compaction.block(summary), prompts.wants_chart(turn["question"]))
    # The forced answer only words results already fetched: thinking off keeps it fast (f03 timed out here).
    thinking = turn["thinking"] and not (turn["force_answer"] and turn["tool_calls_used"]) and not turn["empty_retries"]
    ctx.emit({"type": "status", "text": "Thinking" if thinking else "Answering"})
    remaining = max(turn["deadline"] - time.time(), 0)
    t: AssistantTurn = await ctx.stream(
        ctx.llm, [{"role": "system", "content": system}, *prompts.context(recent)], tools=specs,
        thinking=thinking, timeout_s=max(15.0, remaining + 20),
        on_token=lambda text: ctx.emit({"type": "token", "text": text}))
    for i, call in enumerate(t.tool_calls):
        call["id"] = call["id"] or f"call_{turn['tool_calls_used']}_{i}"
    ctx.emit(_trace(ctx.llm, t.model, t.prompt_tokens, t.completion_tokens, t.ttft_ms, t.total_ms, t.cache_tokens,
                    len(t.tool_calls), "truncated" if t.finish_reason == "length" else "ok", "agent"))
    msgs.append(t.message())
    turn["model"] = t.model or ctx.llm.model
    turn["last_prompt_tokens"] = (t.prompt_tokens or 0) + (t.completion_tokens or 0) or None  # the server's count
    if not t.tool_calls:
        turn["answer"] = t.content.strip()
        if not turn["answer"] and turn["empty_retries"] == 0:  # one retry: no tools, thinking off, "answer now"
            turn.update(empty_retries=1, force_answer=True, force_noted=True)  # EMPTY says it; no FORCE too
            msgs.append({"role": "user", "content": prompts.EMPTY, "internal": True})
        elif not turn["answer"]:
            turn["answer"] = history.fallback_answer(turn, "")
    return {"messages": msgs, "turn": turn}


async def tools_node(state: State, runtime: Runtime[Ctx]) -> dict:
    ctx = runtime.context
    turn = dict(state["turn"])
    msgs = list(state["messages"])
    turn["evidence_ids"] = list(turn["evidence_ids"])
    turn["tool_texts"] = list(turn["tool_texts"])
    for call in msgs[-1].get("tool_calls") or []:
        name, call_id = call["function"]["name"], call["id"]
        if turn["tool_calls_used"] >= ctx.budget.tool_calls or time.time() >= turn["deadline"]:
            turn.update(budget_exhausted=True, force_answer=True)
            msgs.append(_tool_msg(call_id, {"error": "not run: the tool budget for this question is used up"},
                                  "not run (budget)", None))
            continue
        try:
            args = json.loads(call["function"]["arguments"] or "{}")
            if not isinstance(args, dict):
                raise ValueError
        except ValueError:
            msgs.append(_tool_msg(call_id, {"error": "arguments are not a JSON object"}, "bad arguments", None))
            continue
        ctx.emit({"type": "status", "text": f"Calling {name}"})
        ctx.emit({"type": "tool_call", "id": call_id, "name": name, "args": args})
        assert ctx.toolbox is not None
        outcome = await ctx.toolbox.call(name, args, call_id)
        turn["tool_calls_used"] += 1
        if outcome.evidence_id:
            turn["evidence_ids"].append(outcome.evidence_id)
        turn["tool_texts"].append(outcome.text)
        ctx.emit({"type": "tool_result", "id": call_id, "name": name, "evidence_id": outcome.evidence_id,
                  "summary": outcome.summary})
        turn["tool_summaries"] = [*turn.get("tool_summaries", []), f"{name}: {outcome.summary}"]
        msgs.append({"role": "tool", "tool_call_id": call_id, "content": outcome.text[:MAX_TOOL_CHARS],
                     "summary": outcome.summary, "evidence_id": outcome.evidence_id})
    if turn["tool_calls_used"] >= ctx.budget.tool_calls:
        turn["force_answer"] = True
    return {"messages": msgs, "turn": turn}


async def check_node(state: State, runtime: Runtime[Ctx]) -> dict:
    turn = dict(state["turn"])
    msgs = list(state["messages"])
    bad = numbers.unverified(turn["answer"], turn["tool_texts"], turn["question"],
                             chat_block.texts(runtime.context.memory)
                             + compaction.figure_texts(compaction.view(state.get("summary"), msgs)[0]))
    if bad and turn["repairs"] == 0 and skills.load_all()[turn["skill"]].tools:
        runtime.context.emit({"type": "status", "text": "Checking numbers"})
        turn.update(repairs=1, repair_from=len(msgs) - 1)
        msgs.append({"role": "user", "content": prompts.REPAIR.format(figures=", ".join(bad)), "internal": True})
        return {"messages": msgs, "turn": turn}
    turn["unverified"] = bad
    turn["answer"] = skills.with_disclaimer(turn["answer"], skills.load_all()[turn["skill"]])
    return {"turn": turn}


async def finish_node(state: State, runtime: Runtime[Ctx]) -> dict:
    turn = dict(state["turn"])
    msgs = history.finished_messages(list(state["messages"]), turn)
    if len(compaction.split_turns(msgs)) > compaction.MAX_VERBATIM:  # background compaction keeps failing: fold by code
        summary, msgs, _ = compaction.fold(state.get("summary"), msgs)
        return {"messages": msgs, "turn": turn, "summary": summary}
    return {"messages": msgs, "turn": turn}


# ── edges ────────────────────────────────────────────────────────────────────
def after_agent(state: State) -> str:
    last = state["messages"][-1]
    if last.get("internal") and last.get("content") == prompts.EMPTY:
        return "agent"
    return "tools" if last.get("tool_calls") else "check"


def after_check(state: State) -> str:
    last = state["messages"][-1]
    return "agent" if last.get("internal") and last.get("content", "").startswith("Check your answer") else "finish"


def build() -> StateGraph[State, Ctx, State, State]:
    g = StateGraph(State, context_schema=Ctx)
    g.add_node("route", route_node)
    g.add_node("agent", agent_node)
    g.add_node("tools", tools_node)
    g.add_node("check", check_node)
    g.add_node("finish", finish_node)
    g.add_edge(START, "route")
    g.add_edge("route", "agent")
    g.add_conditional_edges("agent", after_agent, {"tools": "tools", "check": "check", "agent": "agent"})
    g.add_edge("tools", "agent")
    g.add_conditional_edges("check", after_check, {"agent": "agent", "finish": "finish"})
    g.add_edge("finish", END)
    return g


# ── helpers ──────────────────────────────────────────────────────────────────
def _tool_msg(call_id: str, payload: dict, summary: str, evidence_id: str | None) -> dict:
    return {"role": "tool", "tool_call_id": call_id, "content": json.dumps(payload), "summary": summary,
            "evidence_id": evidence_id}


def _trace(cfg: ChatLLMConfig, model, prompt_tokens, completion_tokens, ttft_ms, total_ms, cache_tokens,
           tool_calls: int, outcome: str, step: str) -> dict:
    return {"type": "trace", "provider": "local" if is_local(cfg) else "cloud", "model": model or cfg.model,
            "prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens, "ttft_ms": ttft_ms,
            "total_ms": total_ms, "cache_tokens": cache_tokens, "tool_calls": tool_calls, "outcome": outcome,
            "step": step}
