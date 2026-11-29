"""The conversation as a list of messages: what a finished question leaves behind, and what later questions see."""

from __future__ import annotations

import json


def finished_messages(msgs: list[dict], turn: dict) -> list[dict]:
    """The history after a turn: this turn's tool results as summary + evidence id, internal prompts, a repair
    round-trip and empty replies dropped, the final answer kept."""
    start = max(i for i, m in enumerate(msgs) if m.get("role") == "user" and not m.get("internal"))
    head, this_turn = msgs[:start], msgs[start:]
    if turn["repair_from"] is not None:  # drop the first answer and the repair request
        cut = turn["repair_from"] - start
        this_turn = this_turn[:cut] + this_turn[cut + 2:]
    compact = []
    for m in this_turn:
        if m.get("internal") or (m.get("role") == "assistant" and not m.get("tool_calls")
                                 and not (m.get("content") or "").strip()):
            continue
        if m.get("role") == "tool":
            m = {"role": "tool", "tool_call_id": m["tool_call_id"],
                 "content": json.dumps({"summary": m.get("summary"), "evidence_id": m.get("evidence_id")},
                                       ensure_ascii=False)}
        compact.append(m)
    has_answer = any(m.get("role") == "assistant" and not m.get("tool_calls") and m.get("content") for m in compact)
    if turn["answer"] and not has_answer:
        compact.append({"role": "assistant", "content": turn["answer"]})  # a code-written answer (fallback)
    return head + compact


def fallback_answer(turn: dict, why: str) -> str:
    """An answer written by code when the model gave none: what this turn's tools found, as their one-line
    summaries (figures from tool results, so the number check passes them), and what to do next."""
    found = turn.get("tool_summaries") or []
    if not found:
        return ("I couldn't write an answer this time" + (f" ({why})" if why else "") +
                ". Please ask again, or use \"Ask again with thinking\".")
    lines = "\n".join(f"- {s}" for s in found[-6:])
    return (f"I couldn't finish writing the answer{f' ({why})' if why else ''}. What the tools found:\n{lines}\n"
            "Open the tool chips for the full results, or ask again.")


def last_questions(msgs: list[dict], n: int) -> list[dict]:
    """The messages of the last n questions: the model sees these word for word, and nothing older."""
    asked = [i for i, m in enumerate(msgs) if m.get("role") == "user" and not m.get("internal")]
    return msgs[asked[-n]:] if len(asked) > n else msgs


def last_exchange(msgs: list[dict]) -> tuple[str, str] | None:
    """The last user question and the assistant's final answer to it, for routing follow-ups."""
    users = [i for i, m in enumerate(msgs) if m.get("role") == "user" and not m.get("internal")]
    if not users:
        return None
    q = msgs[users[-1]]["content"]
    answers = [m for m in msgs[users[-1]:] if m.get("role") == "assistant" and not m.get("tool_calls")]
    return (q, answers[-1]["content"] if answers else "")
