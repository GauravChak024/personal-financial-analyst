"""Runs one question: opens the tools and the saved conversation, runs the graph, yields its events.

If Node disconnects, the run is cancelled, and the model call and the MCP session with it.
"""

from __future__ import annotations

import asyncio
import os
import time
from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, suppress
from datetime import date
from pathlib import Path
from typing import Any

from ai import config
from ai.agent import graph, history
from ai.agent.llm_stream import is_local, stream_chat
from ai.agent.mcp_tools import open_toolbox
from ai.agent.schemas import AgentError, ChatRequest
from ai.errors import WorkerError

GRACE_S = 45  # beyond the question's time budget, for the final answer call


def db_path() -> str:
    p = Path(os.environ.get("PFA_AGENT_DB") or config.ROOT / "data" / "agent.db")
    p.parent.mkdir(parents=True, exist_ok=True)
    return str(p)


# tools: anything that opens like `open_toolbox` and yields an object with specs()/call() (a ToolBox or a test fake)
ToolsOpener = Callable[..., AbstractAsyncContextManager[Any]]


async def run_chat(req: ChatRequest, *, stream: Callable | None = None, router_chat: Callable | None = None,
                   tools: ToolsOpener | None = None) -> AsyncGenerator[dict]:
    queue: asyncio.Queue[dict | None] = asyncio.Queue()
    task = asyncio.create_task(_run(req, queue.put_nowait, stream or stream_chat, router_chat, tools or open_toolbox))
    try:
        while (event := await queue.get()) is not None:
            yield event
    finally:
        if not task.done():
            task.cancel()
        with suppress(asyncio.CancelledError, Exception):
            await task


async def _run(req: ChatRequest, emit: Callable[[dict | None], None], stream: Callable, router_chat: Callable | None,
               tools: ToolsOpener) -> None:
    from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

    try:
        async with asyncio.timeout(req.budget.seconds + GRACE_S):
            async with tools(req.mcp) as box, AsyncSqliteSaver.from_conn_string(db_path()) as saver:
                app = graph.build().compile(checkpointer=saver)
                config = {"configurable": {"thread_id": req.conversation_id}}
                ctx = graph.Ctx(llm=req.llm, budget=req.budget, today=req.today or date.today().isoformat(),
                                emit=emit, toolbox=box, stream=stream, router_chat=router_chat, memory=req.memory,
                                unseen=req.unseen)
                await app.ainvoke({"turn": graph.new_turn(req.message, req.thinking, req.budget)}, config,  # type: ignore[arg-type]
                                  context=ctx)
                state = (await app.aget_state(config)).values  # type: ignore[arg-type]
                emit(final_event(state["turn"], req))
    except TimeoutError:
        turn = await _close_timed_out_turn(req)
        if turn is not None:
            emit(final_event(turn, req))
        else:
            emit({"type": "error", "code": "timeout", "message": "the question took too long to answer"})
    except (AgentError, WorkerError) as e:   # e.g. the model server isn't running
        emit({"type": "error", "code": e.code, "message": e.message})
    except asyncio.CancelledError:
        raise
    except Exception as e:
        emit({"type": "error", "code": "internal", "message": f"internal error ({type(e).__name__})"})
    finally:
        emit(None)


async def _close_timed_out_turn(req: ChatRequest) -> dict | None:
    """The outer time limit fired. If this question's tools already ran, finish the turn with a code-written answer
    from their summaries and save it, so the conversation continues cleanly. None when nothing ran."""
    from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

    try:
        async with AsyncSqliteSaver.from_conn_string(db_path()) as saver:
            app = graph.build().compile(checkpointer=saver)
            config = {"configurable": {"thread_id": req.conversation_id}}
            state = (await app.aget_state(config)).values  # type: ignore[arg-type]
            turn = dict(state.get("turn") or {})
            fresh = time.time() - turn.get("started", 0) < req.budget.seconds + GRACE_S + 5  # this question, not an older one
            if turn.get("question") != req.message or not fresh or not turn.get("tool_summaries") or not turn.get("skill"):
                return None
            turn.update(answer=history.fallback_answer(turn, "it took too long"), budget_exhausted=True, unverified=[])
            msgs = history.finished_messages(list(state.get("messages") or []), turn)
            await app.aupdate_state(config, {"messages": msgs, "turn": turn}, as_node="finish")  # type: ignore[arg-type]
            return turn
    except Exception:
        return None


def final_event(turn: dict, req: ChatRequest) -> dict:
    out = {"type": "final", "answer": turn["answer"], "evidence_ids": list(dict.fromkeys(turn["evidence_ids"])),
           "skill": turn["skill"], "model": turn["model"] or req.llm.model, "thinking": turn["thinking"],
           "budget_exhausted": turn["budget_exhausted"], "data_left_laptop": not is_local(req.llm)}
    if turn["unverified"]:
        out["unverified_numbers"] = turn["unverified"]
    return out
