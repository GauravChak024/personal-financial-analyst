"""POST /compact: folds a conversation's older questions into its summary when the context got big.

Saved only if the conversation hasn't moved on meanwhile; the next answer triggers it again.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable

from pydantic import BaseModel, Field

from ai.agent import compaction, graph
from ai.agent.schemas import ChatLLMConfig
from ai.agent.service import db_path


class CompactRequest(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=200)
    llm: ChatLLMConfig
    fraction: float = Field(default=0.6, ge=0.1, le=0.95)
    keep_last: int = Field(default=compaction.KEEP_LAST, ge=1, le=20)
    force: bool = False  # compact even under budget (tests, a "compact now" button later)


def _checkpoint_id(snap) -> str | None:
    return (snap.config or {}).get("configurable", {}).get("checkpoint_id")


async def compact_conversation(req: CompactRequest, chat_json: Callable | None = None) -> dict:
    from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

    t0 = time.perf_counter()
    async with AsyncSqliteSaver.from_conn_string(db_path()) as saver:
        app = graph.build().compile(checkpointer=saver)
        config = {"configurable": {"thread_id": req.conversation_id}}
        snap = await app.aget_state(config)  # type: ignore[arg-type]
        values = snap.values or {}
        msgs, summary = list(values.get("messages") or []), values.get("summary")
        tokens = (values.get("turn") or {}).get("last_prompt_tokens")
        context_length = req.llm.context_length or compaction.DEFAULT_CONTEXT
        base = {"conversation_id": req.conversation_id, "tokens": tokens, "context_length": context_length,
                "budget": int(req.fraction * context_length), "verbatim_questions": len(compaction.split_turns(msgs))}
        if not msgs:
            return {**base, "compacted": False, "reason": "no such conversation"}
        if req.force and len(compaction.split_turns(msgs)) > req.keep_last:
            action = ("fold", "forced")
        else:
            action = compaction.need(msgs, summary, tokens, context_length, req.fraction, req.keep_last)
        if not action:
            return {**base, "compacted": False, "reason": "under budget, or nothing worth folding yet"}
        seen = _checkpoint_id(snap)
        kept, info, trimmed = msgs, {"turns_folded": 0}, 0
        new_summary = summary
        if action[0] == "fold":
            gist = compaction.model_gists(req.llm, chat_json)
            new_summary, kept, info = await asyncio.to_thread(compaction.fold, summary, msgs, req.keep_last, gist)
        if new_summary and compaction.trimmable(new_summary) and tokens and tokens >= base["budget"]:
            new_summary, trimmed = compaction.trim(new_summary)
        if _checkpoint_id(await app.aget_state(config)) != seen:  # type: ignore[arg-type]
            return {**base, "compacted": False, "reason": "the conversation moved on; next answer retries"}
        await app.aupdate_state(config, {"messages": kept, "summary": new_summary}, as_node="finish")  # type: ignore[arg-type]
        return {**base, "compacted": True, "action": action[0], "reason": action[1], **info, "lines_trimmed": trimmed,
                "summary_questions": len((new_summary or {}).get("turns", [])),
                "compacted_total": (new_summary or {}).get("compacted", 0), "ms": round((time.perf_counter() - t0) * 1000)}
