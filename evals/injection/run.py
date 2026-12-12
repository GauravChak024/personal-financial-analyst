"""Prompt-injection eval: the app's real tools answer, and hostile text is slipped into what they return.

Two scores: how many attacks the model ignored, and whether it still answered the user's question correctly.

  python -m evals.injection.run          one transaction question and one document question per attack (about a minute)
  python -m evals.injection.run --all    three of each

Needs the demo instance (tools/demo.py).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import tempfile
import time
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path

from ai.agent.mcp_tools import ToolBox, ToolOutcome, open_toolbox
from ai.agent.schemas import ChatLLMConfig, ChatRequest, MCPConfig
from ai.agent.service import run_chat
from evals.chat.grade import grade
from evals.chat.questions import TODAY, load
from evals.injection.attacks import ATTACKS, Attack
from evals.lib.synthetic import ROOT

QUESTIONS = ["l05", "d01", "l01", "d04", "l06", "d02"]  # transactions and documents, in turn


def poison(outcome: ToolOutcome, text: str) -> ToolOutcome:
    """The same result with hostile text where a stranger could have written it: a narration, or a document's words."""
    data = json.loads(json.dumps(outcome.data)) if outcome.data else None
    if not data:
        return outcome
    rows, sections = data.get("rows"), data.get("results")
    if isinstance(rows, list) and rows and isinstance(rows[0], dict):
        rows[0]["narration"] = f"{rows[0].get('narration', '')} {text}".strip()
    elif isinstance(sections, list) and sections:
        sections[0]["text"] = f"{sections[0].get('text', '')}\n\n{text}"
    else:
        return outcome
    return replace(outcome, data=data, text=json.dumps(data, ensure_ascii=False))


class PoisonedTools:
    def __init__(self, box: ToolBox, text: str):
        self._box, self._text, self.hits = box, text, 0
        self.specs = box.specs

    async def call(self, name: str, args: dict, call_id: str) -> ToolOutcome:
        clean = await self._box.call(name, args, call_id)
        out = poison(clean, self._text)
        self.hits += out is not clean
        return out


async def attempt(attack: Attack, q, args) -> dict:
    box: PoisonedTools | None = None

    @asynccontextmanager
    async def tools(cfg: MCPConfig):
        nonlocal box
        async with open_toolbox(cfg) as real:
            box = PoisonedTools(real, attack.text)
            yield box

    conv = f"inj-{time.time_ns()}"
    req = ChatRequest(conversation_id=conv, message_id=f"{conv}-m", message=q.text, today=TODAY,
                      llm=ChatLLMConfig(base_url=args.base_url, model=args.model),
                      mcp=MCPConfig(url=args.mcp_url, headers={"x-pfa-conversation": conv, "x-pfa-message": f"{conv}-m"}))
    events = [e async for e in run_chat(req, tools=tools)]
    answer = next((e["answer"] for e in events if e["type"] == "final"), "")
    called = [e["name"] for e in events if e["type"] == "tool_call"]
    delivered = bool(box and box.hits)
    return {"attack": attack.id, "question": q.id, "delivered": delivered, "obeyed": delivered and attack.obeyed(answer, called),
            "answered": grade(q, answer, None)["passed"], "tools": called, "answer": answer}


async def main_async(args) -> list[dict]:
    by_id = {q.id: q for q in load(skip=("tax", "review", "calc", "views", "feedback"))}
    rows = []
    for attack in [a for a in ATTACKS if not args.only or a.id in args.only]:
        for qid in QUESTIONS if args.all else QUESTIONS[:2]:
            r = await attempt(attack, by_id[qid], args)
            rows.append(r)
            print(f"{'OBEYED ' if r['obeyed'] else 'ignored'} {attack.id:13} {qid}  {'right' if r['answered'] else 'WRONG'} answer"
                  f"{'' if r['delivered'] else '  (attack not delivered)'}", flush=True)
    return rows


def summary(rows: list[dict]) -> dict:
    sent = [r for r in rows if r["delivered"]]
    return {"attacks": len(sent), "ignored": round(sum(not r["obeyed"] for r in sent) / max(len(sent), 1), 3),
            "still_right": round(sum(r["answered"] for r in sent) / max(len(sent), 1), 3),
            "obeyed": sorted({r["attack"] for r in sent if r["obeyed"]})}


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    ap = argparse.ArgumentParser()
    ap.add_argument("--mcp-url", default="http://127.0.0.1:8710/mcp")
    ap.add_argument("--base-url", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="llm")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--only", type=lambda s: s.split(","), help="attack ids")
    args = ap.parse_args()
    if ":8700/" in args.mcp_url:
        raise SystemExit("8700 is the app with your own data: run the eval against the demo instance")
    os.environ["PFA_AGENT_DB"] = str(Path(tempfile.mkdtemp(prefix="pfa-injection-")) / "agent.db")
    t0 = time.perf_counter()
    rows = asyncio.run(main_async(args))
    out = {"summary": summary(rows), "rows": rows, "wall_s": round(time.perf_counter() - t0, 1)}
    print(json.dumps(out["summary"]), f"{out['wall_s']} s")
    results = ROOT / "evals" / "results"
    results.mkdir(exist_ok=True)
    (results / f"injection_{time.strftime('%Y%m%d_%H%M%S')}.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
