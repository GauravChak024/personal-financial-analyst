"""Compaction eval: 40 questions in one long conversation, then "what did you tell me for question 3?".

Checks that no call outgrows the context window, that answers stay right, and that the early figure survives the summary.
Needs the synthetic instance. Run: python -m evals.compaction.run [--context 16384]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path

from ai.agent import compaction
from ai.agent.compact_service import CompactRequest, compact_conversation
from ai.agent.schemas import ChatLLMConfig, ChatRequest, MCPConfig
from ai.agent.service import run_chat
from evals.chat.grade import grade, has_amount
from evals.chat.questions import TODAY, Q, load
from evals.lib.synthetic import ROOT

RESULTS = ROOT / "evals" / "results"
SKILLS = ("spending-questions", "transactions-lookup", "spending-review", "explain-app", "capital-gains")
RECALL_OF = 3


def pick(n: int = 40) -> list[Q]:
    """Fast-tier questions with gold, no follow-ups; question 3 has a gold amount to recall."""
    qs = [q for q in load(skip=["docs", "feedback"])
          if q.skill in SKILLS and not q.follows and not q.refuse][:n]
    if len(qs) < n:
        raise SystemExit(f"only {len(qs)} questions available")
    third = next(i for i, q in enumerate(qs) if q.amounts and i >= RECALL_OF - 1)
    qs[RECALL_OF - 1], qs[third] = qs[third], qs[RECALL_OF - 1]
    return qs


async def ask(text: str, conv: str, n: int, args) -> dict:
    llm = ChatLLMConfig(base_url=args.base_url, model=args.model, context_length=args.context)
    req = ChatRequest(conversation_id=conv, message_id=f"{conv}-{n}", message=text, today=TODAY, llm=llm,
                      mcp=MCPConfig(url=args.mcp_url, headers={"x-pfa-conversation": conv, "x-pfa-message": f"{conv}-{n}"}))
    t0 = time.perf_counter()
    events = [e async for e in run_chat(req) if e["type"] != "token"]
    final = next((e for e in events if e["type"] == "final"), {})
    traces = [e for e in events if e["type"] == "trace"]
    peak = max(((t["prompt_tokens"] or 0) + (t["completion_tokens"] or 0) for t in traces), default=0)
    return {"answer": final.get("answer", ""), "skill": next((e["skill"] for e in events if e["type"] == "route"), None),
            "error": next((e for e in events if e["type"] == "error"), None), "peak_tokens": peak,
            "wall_s": round(time.perf_counter() - t0, 2), "unverified": final.get("unverified_numbers", [])}


async def main_async(args) -> dict:
    qs = pick()
    conv = f"compaction-eval-{time.strftime('%H%M%S')}"
    llm = ChatLLMConfig(base_url=args.base_url, model=args.model, context_length=args.context)
    rows, compactions = [], []
    t_all = time.perf_counter()
    for n, q in enumerate(qs, start=1):
        r = await ask(q.text, conv, n, args)
        g = grade(q, r["answer"], r["skill"])
        rows.append({"n": n, "id": q.id, "question": q.text, **r, "passed": g["passed"], "missing": g["missing"]})
        c = ({"compacted": False} if args.baseline
             else await compact_conversation(CompactRequest(conversation_id=conv, llm=llm, fraction=args.fraction)))
        if c["compacted"]:
            compactions.append({"after": n, **{k: c.get(k) for k in ("action", "reason", "turns_folded", "lines_trimmed",
                                                                       "gist", "gist_ms", "ms", "compacted_total",
                                                                       "tokens", "budget")}})
        print(f"{'PASS' if g['passed'] else 'FAIL'} {n:2d} {q.id} {r['wall_s']:5.1f}s peak={r['peak_tokens']:5d} "
              f"{'COMPACTED ' + str(c.get('action')) + ' ' + str(c.get('turns_folded')) + ' ' + str(c.get('gist', '')) + ' trimmed=' + str(c.get('lines_trimmed')) if c['compacted'] else ''}",
              flush=True)
    third = rows[RECALL_OF - 1]
    said = compaction.figures(third["answer"])
    recall_q = (f'Going back to my question {RECALL_OF} ("{third["question"]}"): what figure did you give me then? '
                "Quote it exactly.")
    r = await ask(recall_q, conv, len(qs) + 1, args)
    gold = qs[RECALL_OF - 1].amounts[0]
    recall = {"question": recall_q, **r, "said_at_3": said,
              "repeats_what_3_said": bool(said) and all(f in r["answer"] for f in said[:1]),
              "matches_gold": has_amount(r["answer"], gold), "gold": gold,
              "q3_was_folded": bool(compactions) and compactions[-1]["compacted_total"] >= RECALL_OF}
    print(f"RECALL q{RECALL_OF}: said then {said[:2]} -> now {r['answer'][:160]!r} | repeats={recall['repeats_what_3_said']} "
          f"gold={recall['matches_gold']} folded={recall['q3_was_folded']}", flush=True)
    peaks = [x["peak_tokens"] for x in rows] + [r["peak_tokens"]]
    return {"summary": {
        "questions": len(rows), "answer_accuracy": round(sum(x["passed"] for x in rows) / len(rows), 3),
        "errors": sum(bool(x["error"]) for x in rows), "unverified_answers": sum(bool(x["unverified"]) for x in rows),
        "context": args.context, "budget": int(args.fraction * args.context), "max_peak_tokens": max(peaks),
        "over_window": sum(p >= args.context for p in peaks), "compactions": len(compactions), "model_calls_for_gists": sum(1 for c in compactions if c.get("gist_ms")),
        "median_s": sorted(x["wall_s"] for x in rows)[len(rows) // 2],
        "recall_repeats": recall["repeats_what_3_said"], "recall_gold": recall["matches_gold"],
        "recall_folded": recall["q3_was_folded"], "baseline": args.baseline, "wall_s": round(time.perf_counter() - t_all, 1)},
        "compactions": compactions, "recall": recall, "rows": rows}


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    ap = argparse.ArgumentParser()
    ap.add_argument("--mcp-url", default="http://127.0.0.1:8710/mcp")
    ap.add_argument("--base-url", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="llm")
    ap.add_argument("--context", type=int, default=16_384, help="the context window to budget for (local: 65,536)")
    ap.add_argument("--fraction", type=float, default=0.6)
    ap.add_argument("--baseline", action="store_true",
                    help="compare with no compaction: only the last 6 questions, no summary")
    args = ap.parse_args()
    if args.baseline:
        def last_window(summary, msgs, window=compaction.WINDOW):
            turns = compaction.split_turns(msgs)
            return None, [m for t in turns[-window:] for m in t]
        compaction.view = last_window  # graph.py looks it up at call time
    if ":8700/" in args.mcp_url:
        raise SystemExit("8700 is the app with the user's real data: run the eval against the synthetic instance")
    os.environ["PFA_AGENT_DB"] = str(Path(tempfile.mkdtemp(prefix="pfa-compaction-eval-")) / "agent.db")
    out = asyncio.run(main_async(args))
    print(json.dumps(out["summary"], indent=1))
    RESULTS.mkdir(exist_ok=True)
    path = RESULTS / f"compaction_{time.strftime('%Y%m%d_%H%M%S')}.json"
    path.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"-> {path}")


if __name__ == "__main__":
    main()
