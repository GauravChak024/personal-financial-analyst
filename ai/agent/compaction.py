"""Keeps long conversations short: the last few questions stay word for word, older ones become summary lines.

Code copies the figures into the summary and the model only adds a gist without digits, so no number is ever reworded.
The window is small on purpose: with 30 questions in view, the 9B model sometimes answered an earlier one.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable

WINDOW = 6  # questions the answering model sees verbatim; older ones appear as summary lines
KEEP_LAST = WINDOW  # questions kept verbatim in the checkpoint after a compaction
FOLD_BATCH = 4  # fold only when at least this many questions wait beyond the window (one model call per batch)
TRIM_KEEP = 20  # over budget with nothing to fold: summary lines older than the newest 20 lose their gist
MAX_VERBATIM = 40  # beyond this, the oldest are folded by code at the end of a turn, model or not
DEFAULT_CONTEXT = 32_768  # when the provider doesn't say
SUMMARY_MAX = 80  # summary entries kept; older ones are dropped (their evidence stays in app.db)
GIST_MAX = 160

_FIGURE = re.compile(
    r"₹\s?-?[\d,]+(?:\.\d+)?(?:\s?(?:lakh|crore|cr|k)\b)?"
    r"|-?\d+(?:\.\d+)?\s?%"
    r"|\b\d[\d,]*\s+(?:transactions|orders|charges|payments|rows|months|days|times|subscriptions|merchants)\b",
    re.IGNORECASE)
_DIGIT = re.compile(r"\d")

GIST_SCHEMA = {
    "type": "object",
    "properties": {
        "turns": {"type": "array", "items": {"type": "object", "properties": {
            "n": {"type": "integer"}, "gist": {"type": "string"}}, "required": ["n", "gist"],
            "additionalProperties": False}},
        "open_threads": {"type": "array", "items": {"type": "string"}, "maxItems": 3},
    },
    "required": ["turns", "open_threads"],
    "additionalProperties": False,
}

GIST_PROMPT = """You compress an old part of a chat between a user and their personal-finance assistant.
For each exchange, write a gist: one short line (at most 20 words) saying what was asked and what kind of answer was given.
Never write any number, amount, date, count or percentage in a gist: the exact figures are kept separately by the app.
Also list up to 3 open threads: things the user asked that were not fully answered, or said they would come back to (no numbers). Use an empty list when there are none."""


def figures(text: str) -> list[str]:
    """Amounts, percentages and counts-with-units exactly as written, in order, without repeats (at most 12)."""
    out: list[str] = []
    for m in _FIGURE.finditer(text or ""):
        f = m.group(0).strip()
        if f not in out:
            out.append(f)
    return out[:12]


def split_turns(msgs: list[dict]) -> list[list[dict]]:
    """The history as questions: each starts at a (non-internal) user message."""
    turns: list[list[dict]] = []
    for m in msgs:
        if m.get("role") == "user" and not m.get("internal"):
            turns.append([m])
        elif turns:
            turns[-1].append(m)
    return turns


def _final(turn: list[dict]) -> dict:
    finals = [m for m in turn if m.get("role") == "assistant" and not m.get("tool_calls") and (m.get("content") or "").strip()]
    return finals[-1] if finals else {}


def _checked_figures(final: dict) -> list[str]:
    """The answer's figures minus any the number check flagged when it was given (graph marks them `unverified`)."""
    from ai.agent.numbers import to_paise

    flagged = {to_paise(u) for u in final.get("unverified") or []} | set(final.get("unverified") or [])
    return [f for f in figures(final.get("content") or "") if f not in flagged and to_paise(f) not in flagged]


def _evidence(turn: list[dict]) -> list[str]:
    ids = []
    for m in turn:
        if m.get("role") != "tool":
            continue
        try:
            eid = json.loads(m.get("content") or "{}").get("evidence_id")
        except (ValueError, AttributeError):
            eid = m.get("evidence_id")
        if eid and eid not in ids:
            ids.append(eid)
    return ids


def _first_sentence(text: str) -> str:
    s = re.split(r"(?<=[.!?])\s|\n", text.strip(), maxsplit=1)[0]
    return s if len(s) <= GIST_MAX else s[: GIST_MAX - 1].rstrip() + "…"


def entry(turn: list[dict], n: int) -> dict:
    final = _final(turn)
    ans = (final.get("content") or "").strip()
    return {"n": n, "question": turn[0]["content"][:200], "figures": _checked_figures(final),
            "evidence_ids": _evidence(turn), "gist": _first_sentence(ans), "answer": ans}


def need(msgs: list[dict], summary: dict | None, last_tokens: int | None, context_length: int | None,
         fraction: float, keep_last: int = KEEP_LAST) -> tuple[str, str] | None:
    """(action, reason) with action fold | trim, or None. Over budget: fold once FOLD_BATCH questions wait beyond the
    window (fewer: they already show as code lines, so waiting costs nothing), else trim old summary lines; past
    MAX_VERBATIM: fold whatever the budget."""
    verbatim = len(split_turns(msgs))
    if verbatim > MAX_VERBATIM:
        return "fold", f"{verbatim} questions verbatim (cap {MAX_VERBATIM})"
    budget = int(fraction * (context_length or DEFAULT_CONTEXT))
    if not last_tokens or last_tokens < budget:
        return None
    why = f"{last_tokens} tokens ≥ {budget} ({fraction:.0%} of {context_length or DEFAULT_CONTEXT})"
    if verbatim - keep_last >= FOLD_BATCH:
        return "fold", why
    if trimmable(summary):
        return "trim", why
    return None


def trimmable(summary: dict | None) -> bool:
    return any(not e.get("trimmed") for e in (summary or {}).get("turns", [])[:-TRIM_KEEP])


def trim(summary: dict) -> tuple[dict, int]:
    """Older lines keep their number, a short question, figures and evidence ids; the gist goes. → (summary, lines trimmed)."""
    turns, n = [dict(e) for e in summary.get("turns", [])], 0
    for e in turns[:-TRIM_KEEP]:
        if not e.get("trimmed"):
            e.update(gist="", question=e["question"][:80], trimmed=True)
            n += 1
    return {**summary, "turns": turns}, n


GistFn = Callable[[list[dict]], tuple[dict[int, str], list[str]]]


def fold(summary: dict | None, msgs: list[dict], keep_last: int = KEEP_LAST,
         gist_fn: GistFn | None = None) -> tuple[dict, list[dict], dict]:
    """Fold all but the last `keep_last` questions into the summary. → (summary, kept messages, info)."""
    summary = summary or {"compacted": 0, "turns": [], "open_threads": []}
    turns = split_turns(msgs)
    old, keep = turns[:-keep_last] if keep_last else turns, turns[-keep_last:] if keep_last else []
    first_n = summary["compacted"] + 1
    entries = [entry(t, first_n + i) for i, t in enumerate(old)]
    info: dict = {"turns_folded": len(entries), "gist": "none", "gist_ms": None}
    threads = list(summary.get("open_threads", []))
    if gist_fn and entries:
        t0 = time.perf_counter()
        try:
            gists, new_threads = gist_fn(entries)
            used = 0
            for e in entries:
                g = (gists.get(e["n"]) or "").strip()
                if g and not _DIGIT.search(g) and len(g) <= GIST_MAX:
                    e["gist"] = g
                    used += 1
            threads = [t.strip()[:GIST_MAX] for t in new_threads if t.strip() and not _DIGIT.search(t)][:3]
            info["gist"] = f"model ({used}/{len(entries)} used)"
        except Exception as e:  # noqa: BLE001 — any failure leaves the code-only summary
            info["gist"] = f"code only ({type(e).__name__})"
        info["gist_ms"] = round((time.perf_counter() - t0) * 1000)
    for e in entries:
        e.pop("answer", None)
    new = {"compacted": summary["compacted"] + len(entries),
           "turns": (summary["turns"] + entries)[-SUMMARY_MAX:], "open_threads": threads}
    kept = [m for t in keep for m in t]
    return new, kept, info


def model_gists(llm, chat_json: Callable | None = None) -> GistFn:
    """The gist call for `fold`: one schema-constrained request over the folded exchanges."""
    from ai.llm import chat_json as default_chat_json

    def run(entries: list[dict]) -> tuple[dict[int, str], list[str]]:
        call = chat_json or default_chat_json
        shown = "\n\n".join(f"Exchange {e['n']}\nUser: {e['question']}\nAssistant: {e['answer'][:600]}" for e in entries)
        reply = call(llm, [{"role": "system", "content": GIST_PROMPT}, {"role": "user", "content": shown}], GIST_SCHEMA,
                     max_tokens=60 * len(entries) + 120)
        data = reply.content if isinstance(reply.content, dict) else {}
        gists = {int(t["n"]): str(t["gist"]) for t in data.get("turns", []) if isinstance(t, dict) and "n" in t}
        return gists, [str(t) for t in data.get("open_threads", [])]

    return run


def view(summary: dict | None, msgs: list[dict], window: int = WINDOW) -> tuple[dict | None, list[dict]]:
    """What the answering model sees: the last `window` questions verbatim; anything older that compaction hasn't
    folded yet is added to the summary by code (question, figures, evidence ids, first sentence). Nothing is saved:
    the checkpoint changes only through `/compact` or the MAX_VERBATIM fold."""
    if len(split_turns(msgs)) <= window:
        return summary, msgs
    shown, recent, _ = fold(summary, msgs, keep_last=window)
    return shown, recent


def block(summary: dict | None) -> str:
    """The summary as a system-prompt section (empty when nothing has been compacted)."""
    if not summary or not summary.get("turns"):
        return ""
    lines = ["Earlier in this conversation (compacted; the figures are exactly as you gave them then, with the "
             "evidence IDs of the tool results behind them; quote them as written):"]
    for e in summary["turns"]:
        figs = f" | figures: {', '.join(e['figures'])}" if e["figures"] else ""
        ev = f" [{', '.join(e['evidence_ids'])}]" if e["evidence_ids"] else ""
        gist = f" → {e['gist']}" if e.get("gist") else ""
        lines.append(f"Q{e['n']}: {e['question']}{gist}{figs}{ev}")
    if summary.get("open_threads"):
        lines.append("Open threads: " + "; ".join(summary["open_threads"]))
    return "\n".join(lines)


def figure_texts(summary: dict | None) -> list[str]:
    """Texts whose numbers the number check accepts (figures copied by code from earlier checked answers)."""
    return [", ".join(e["figures"]) for e in (summary or {}).get("turns", []) if e["figures"]]

