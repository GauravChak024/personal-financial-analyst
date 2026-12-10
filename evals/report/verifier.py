"""Plants wrong figures in a finished year review and counts how many the number check catches.

Wrong means: a changed digit, another section's figure, a sum of two figures, an invented amount, a shifted percentage or
count. A planted figure that equals a true one is listed apart: a check by value can't tell them apart.
Run: python -m evals.report.verifier --report 1 [--llm]
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
import time
import urllib.request

from ai.agent.numbers import to_paise
from ai.report.section import _PERCENT, bad_figures

_AMOUNT = re.compile(r"₹\s?[\d,]+(?:\.\d+)?")
_COUNT = re.compile(r"\b(\d+)\s+(transactions|entries|orders|charges|lots|payments)\b")


def rupees(paise: int) -> str:
    r, p = divmod(abs(paise), 100)
    s = str(r)
    head, tail = s[:-3], s[-3:]
    while len(head) > 2:
        tail = f"{head[-2:]},{tail}"
        head = head[:-2]
    return f"₹{head + ',' if head else ''}{tail}.{p:02d}"


def plants(text: str, others: list[str], rng: random.Random) -> list[tuple[str, str, str]]:
    """(kind, planted text, the planted figure) for one verified section text."""
    out = []
    amounts = _AMOUNT.findall(text)
    if amounts:
        a = amounts[0]
        digits = [i for i, ch in enumerate(a) if ch.isdigit()]
        i = digits[-3] if len(digits) >= 3 else digits[-1]
        new = a[:i] + str((int(a[i]) + 5) % 10) + a[i + 1:]
        out.append(("digit", text.replace(a, new, 1), new))
        foreign = [o for o in others if o not in text]
        if foreign:
            f = rng.choice(foreign)
            out.append(("swap", text.replace(a, f, 1), f))
    if len(amounts) >= 2:
        p = (to_paise(amounts[0].lstrip("₹").strip()) or 0) + (to_paise(amounts[1].lstrip("₹").strip()) or 0)
        out.append(("sum", text + f" Together that is {rupees(p)}.", rupees(p)))
    made_up = rupees(rng.randint(10_00, 9_99_999_00))
    out.append(("invent", text + f" You also spent {made_up} on travel.", made_up))
    pm = _PERCENT.search(text)
    if pm:
        new = f"{float(pm.group(1)) + 3:g}%"
        out.append(("percent", text.replace(pm.group(0), new, 1), new))
    cm = _COUNT.search(text)
    if cm:
        new = f"{int(cm.group(1)) + 1} {cm.group(2)}"
        out.append(("count", text.replace(cm.group(0), new, 1), new.split()[0]))
    return out


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    ap = argparse.ArgumentParser()
    ap.add_argument("--report", type=int, required=True)
    ap.add_argument("--base", default="http://127.0.0.1:8710")
    ap.add_argument("--llm", action="store_true", help="also run a sample through the real model's repair path")
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()
    if ":8700" in args.base:
        raise SystemExit("8700 is the app with the user's real data: use the synthetic instance")
    with urllib.request.urlopen(f"{args.base}/api/reports/{args.report}") as r:
        report = json.load(r)
    rng = random.Random(args.seed)
    sections = [s for s in report["sections"] if s.get("facts")]
    all_amounts = [a for s in sections for a in _AMOUNT.findall(s["markdown"])]
    by_kind: dict[str, list[int]] = {}
    false_alarms, rows, coincide = 0, [], []
    t0 = time.perf_counter()
    for s in sections:
        facts = json.dumps({"results": s["facts"]}, ensure_ascii=False)
        clean = bad_figures(s["markdown"], facts)
        false_alarms += len(clean)
        for kind, text, figure in plants(s["markdown"], all_amounts, rng):
            if not bad_figures(figure if figure.startswith("₹") or figure.endswith("%") else f"{figure} lots", facts):
                coincide.append({"section": s["key"], "kind": kind, "planted": figure})  # a real value: nothing wrong planted
                continue
            flagged = bad_figures(text, facts)
            hit = any(figure in f or f in figure for f in flagged)
            by_kind.setdefault(kind, []).append(int(hit))
            rows.append({"section": s["key"], "kind": kind, "planted": figure, "caught": hit, "flagged": flagged})
            if not hit:
                print(f"MISSED {s['key']} {kind} {figure}: flagged {flagged}")
    ms = round((time.perf_counter() - t0) * 1000)
    total = sum(len(v) for v in by_kind.values())
    caught = sum(sum(v) for v in by_kind.values())
    summary = {"sections": len(sections), "planted": total, "caught": caught,
               "by_kind": {k: f"{sum(v)}/{len(v)}" for k, v in sorted(by_kind.items())},
               "false_alarms_on_clean_text": false_alarms, "check_ms_total": ms,
               "not_counted_equal_a_real_value": [f"{c['section']} {c['kind']} {c['planted']}" for c in coincide]}
    if args.llm:
        from ai.agent.schemas import ChatLLMConfig
        from ai.report.section import SectionRequest, write_section

        llm = ChatLLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm")
        repaired = []
        for s in sections[:4]:
            facts = {"results": s["facts"]}
            planted = plants(s["markdown"], all_amounts, rng)[0][1]
            req = SectionRequest(tax_year=report["tax_year"], key=s["key"], title=s["title"], facts=facts, llm=llm)
            first = {"n": 0}

            def chat(cfg, messages, schema, max_tokens=400, _planted=planted, _first=first):
                from ai.llm import LLMReply, chat_json
                if _first["n"] == 0:  # the "model's" first draft is the planted one; the repair is the real model
                    _first["n"] = 1
                    return LLMReply({"markdown": _planted}, "", "planted", 0, 0, 0)
                return chat_json(cfg, messages, schema, max_tokens=max_tokens)

            out = write_section(req, chat)
            left = bad_figures(out["markdown"], json.dumps(facts, ensure_ascii=False))
            repaired.append({"section": s["key"], "repaired": out["repaired"], "removed": len(out["removed"]),
                             "left_unverified": left, "ms": out["ms"]})
            print(f"LLM {s['key']}: repaired={out['repaired']} removed={len(out['removed'])} left={left} {out['ms']} ms")
        summary["llm_repair"] = {"drafts": len(repaired), "clean_after": sum(not r["left_unverified"] for r in repaired),
                                 "removed_sentences": sum(r["removed"] for r in repaired), "rows": repaired}
    print(json.dumps({k: v for k, v in summary.items() if k != "llm_repair"} | (
        {"llm_repair": {k: v for k, v in summary["llm_repair"].items() if k != "rows"}} if args.llm else {}), indent=1))


if __name__ == "__main__":
    main()
