"""Chat eval: the real agent answers every question on the synthetic instance and code grades the answers.

Start the instance first: python tools/demo.py. Takes about 8 minutes; take logs/llm-eval.lock meanwhile.

  python -m evals.chat.run                        every question
  python -m evals.chat.run --only s01,f03         some of them
  python -m evals.chat.run --skip tax,docs        leave sets out
  python -m evals.chat.run --ab                   also compare thinking on and off for the SQL questions
  python -m evals.chat.run --router-only          only which skill is picked (needs just the model)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path

from ai.agent import versions
from ai.agent.schemas import ChatLLMConfig, ChatRequest, MCPConfig
from ai.agent.service import run_chat
from ai.agent.skills import load_all as load_skills
from evals.chat.grade import grade
from evals.chat.questions import SETS, TODAY, Q, load
from evals.lib.synthetic import ROOT

RESULTS = ROOT / "evals" / "results"


async def ask(q: Q, conv: str, args, thinking: bool | None = None) -> dict:
    req = ChatRequest(conversation_id=conv, message_id=f"{conv}-{q.id}", message=q.text, today=TODAY,
                      llm=ChatLLMConfig(base_url=args.base_url, model=args.model),
                      mcp=MCPConfig(url=args.mcp_url, headers={"x-pfa-conversation": conv,
                                                               "x-pfa-message": f"{conv}-{q.id}"}),
                      thinking=thinking)
    t0 = time.perf_counter()
    first_token = None
    events = []
    async for ev in run_chat(req):
        if ev["type"] == "token":
            first_token = first_token or time.perf_counter() - t0
            continue
        events.append(ev)
    wall = time.perf_counter() - t0
    final = next((e for e in events if e["type"] == "final"), None)
    route = next((e for e in events if e["type"] == "route"), {})
    traces = [e for e in events if e["type"] == "trace"]
    answer = final["answer"] if final else ""
    g = grade(q, answer, route.get("skill"))
    return {"id": q.id, "question": q.text, "expected_skill": q.skill, "skill": route.get("skill"),
            "skill_version": route.get("skill_version"), "thinking": route.get("thinking"), "answer": answer, **g,
            "error": next((e for e in events if e["type"] == "error"), None),
            "unverified": (final or {}).get("unverified_numbers", []),
            "budget_exhausted": (final or {}).get("budget_exhausted"),
            "tool_calls": [e["name"] for e in events if e["type"] == "tool_call"],
            "llm_calls": len(traces), "llm_ms": sum(t["total_ms"] or 0 for t in traces),
            "prompt_tokens": sum(t["prompt_tokens"] or 0 for t in traces),
            "cache_tokens": sum(t["cache_tokens"] or 0 for t in traces),
            "wall_s": round(wall, 2), "first_token_s": round(first_token, 2) if first_token else None}


def summary(rows: list[dict]) -> dict:
    def stats(xs):
        xs = sorted(xs)
        return {"n": len(xs), "median": round(statistics.median(xs), 2) if xs else None,
                "p90": round(xs[min(len(xs) - 1, int(0.9 * len(xs)))], 2) if xs else None}

    skills = sorted({r["expected_skill"] for r in rows})
    return {
        "questions": len(rows),
        "router_accuracy": round(sum(r["route_ok"] for r in rows) / len(rows), 3),
        "answer_accuracy": round(sum(r["passed"] for r in rows) / len(rows), 3),
        "by_skill": {s: {"n": sum(r["expected_skill"] == s for r in rows),
                         "routed_right": sum(r["route_ok"] for r in rows if r["expected_skill"] == s),
                         "answered_right": sum(r["passed"] for r in rows if r["expected_skill"] == s)} for s in skills},
        "latency_fast_s": stats([r["wall_s"] for r in rows if not r["thinking"]]),
        "latency_thinking_s": stats([r["wall_s"] for r in rows if r["thinking"]]),
        "first_token_fast_s": stats([r["first_token_s"] for r in rows if not r["thinking"] and r["first_token_s"]]),
        "tool_calls_per_question": round(statistics.mean(len(r["tool_calls"]) for r in rows), 2),
        "unverified_answers": sum(bool(r["unverified"]) for r in rows),
        "budget_exhausted": sum(bool(r["budget_exhausted"]) for r in rows),
        "errors": sum(bool(r["error"]) for r in rows),
        "feedback_cases": {"n": len(fb := [r for r in rows if r["id"].startswith("fb")]),
                           "passed": sum(r["passed"] for r in fb)},
        "versions": {"prompts": versions.prompts_version(),
                     "skills": {name: s.version for name, s in sorted(load_skills().items())}},
    }


async def main_async(args) -> dict:
    qs = load(skip=args.skip)
    if args.only:
        keep = set(args.only.split(","))
        qs = [q for q in qs if q.id in keep or q.follows in keep]
    run_id = time.strftime("%H%M%S")
    t0 = time.perf_counter()
    rows = []
    for q in qs:
        conv = f"eval-{run_id}-{q.follows or q.id}"
        r = await ask(q, conv, args)
        rows.append(r)
        mark = "PASS" if r["passed"] else "FAIL"
        print(f"{mark} {q.id} route={r['skill']}{'*' if not r['route_ok'] else ''} think={r['thinking']} "
              f"{r['wall_s']:5.1f}s tools={r['tool_calls']} {r['missing'] or ''} {'UNVERIFIED ' + str(r['unverified']) if r['unverified'] else ''}"
              f"{' ERROR ' + str(r['error']) if r['error'] else ''}", flush=True)
    out: dict = {"main": {"summary": summary(rows), "rows": rows}}
    if args.ab:
        ab = {}
        for mode in (False, True):
            ab_rows = [await ask(q, f"eval-{run_id}-ab{int(mode)}-{q.id}", args, thinking=mode)
                       for q in qs if q.skill == "free-sql"]
            ab["thinking_on" if mode else "thinking_off"] = {
                "accuracy": round(sum(r["passed"] for r in ab_rows) / max(len(ab_rows), 1), 3),
                "median_s": round(statistics.median(r["wall_s"] for r in ab_rows), 2) if ab_rows else None,
                "rows": [{k: r[k] for k in ("id", "passed", "missing", "wall_s", "answer", "tool_calls")}
                         for r in ab_rows]}
            print(f"A/B thinking={'on' if mode else 'off'}: {ab['thinking_on' if mode else 'thinking_off']['accuracy']} "
                  f"median {ab['thinking_on' if mode else 'thinking_off']['median_s']} s", flush=True)
        out["free_sql_thinking_ab"] = ab
    out["wall_s"] = round(time.perf_counter() - t0, 1)
    return out


def router_only(args) -> dict:
    """Router accuracy and latency on every question (follow-ups get their parent question as context)."""
    from ai.agent import router
    from ai.llm import LLMConfig

    cfg = LLMConfig(base_url=args.base_url, model=args.model)
    qs = load(skip=args.skip)
    by_id = {q.id: q for q in qs}
    rows = []
    for q in qs:
        prev = (by_id[q.follows].text, "") if q.follows else None
        t0 = time.perf_counter()
        r = router.route(q.text, prev, cfg)
        rows.append({"id": q.id, "expected": q.skill, "skill": r.skill, "thinking": r.thinking,
                     "ok": q.skill_ok(r.skill), "ms": round((time.perf_counter() - t0) * 1000),
                     "server_ms": r.reply.ms if r.reply else None})
        print(f"{'ok ' if rows[-1]['ok'] else 'BAD'} {q.id} {r.skill} (want {q.skill}) think={r.thinking} "
              f"{rows[-1]['ms']} ms", flush=True)
    ms = sorted(x["ms"] for x in rows)
    return {"router_only": {"accuracy": round(sum(x["ok"] for x in rows) / len(rows), 3), "n": len(rows),
                            "median_ms": ms[len(ms) // 2], "p90_ms": ms[int(0.9 * len(ms))],
                            "free_sql_thinking": sum(x["thinking"] for x in rows if x["expected"] == "free-sql"),
                            "rows": rows}}


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]  # ₹ in answers; Windows pipes default to cp1252
    ap = argparse.ArgumentParser()
    ap.add_argument("--mcp-url", default="http://127.0.0.1:8710/mcp")
    ap.add_argument("--base-url", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="llm")
    ap.add_argument("--only")
    ap.add_argument("--skip", default=[], type=lambda s: s.split(","), help=f"sets to leave out: {', '.join(SETS)}")
    ap.add_argument("--ab", action="store_true", help="also compare thinking on and off for the SQL questions")
    ap.add_argument("--router-only", action="store_true")
    args = ap.parse_args()
    if args.router_only:
        out = router_only(args)
        print(json.dumps({k: v for k, v in out["router_only"].items() if k != "rows"}))
        RESULTS.mkdir(exist_ok=True)
        (RESULTS / f"chat_router_{time.strftime('%Y%m%d_%H%M%S')}.json").write_text(json.dumps(out, indent=2),
                                                                                      encoding="utf-8")
        return
    if ":8700/" in args.mcp_url:
        raise SystemExit("8700 is the app with the user's real data: run the eval against the synthetic instance")
    os.environ["PFA_AGENT_DB"] = str(Path(tempfile.mkdtemp(prefix="pfa-chat-eval-")) / "agent.db")
    out = asyncio.run(main_async(args))
    print(json.dumps(out["main"]["summary"], indent=1))
    RESULTS.mkdir(exist_ok=True)
    kind = "chat_part" if args.only or args.skip else "chat"   # the gate only compares full runs
    path = RESULTS / f"{kind}_{time.strftime('%Y%m%d_%H%M%S')}.json"
    path.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"total {out['wall_s']} s -> {path}")


if __name__ == "__main__":
    main()
