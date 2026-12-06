"""Memory eval: does the app suggest the right facts to remember, and stay quiet otherwise?

Run: python -m evals.memory.run
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from pathlib import Path

from ai.llm import LLMConfig
from ai.memory.extract import extract
from ai.memory.schemas import ExtractRequest, MemoryFact
from evals.memory.cases import CASES, Case

RESULTS = Path(__file__).resolve().parents[2] / "evals" / "results"


def grade(case: Case, out: dict) -> dict:
    keys = [p["key"] for p in out["proposals"]]
    ok = (set(case.keys) <= set(keys) and len(keys) <= 2) if case.keys else not keys
    return {"id": case.id, "ok": ok, "expected": list(case.keys), "proposed": out["proposals"],
            "dropped": out.get("dropped", []), "skipped": out.get("skipped"), "ms": (out.get("llm") or {}).get("ms")}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="llm")
    args = ap.parse_args()
    llm = LLMConfig(base_url=args.base_url, model=args.model, timeout_ms=60_000)
    rows = []
    t0 = time.perf_counter()
    for case in CASES:
        req = ExtractRequest(message=case.message, llm=llm,
                             existing=[MemoryFact(key=k, fact=f) for k, f in case.existing])
        row = grade(case, extract(req))
        rows.append(row)
        mark = "ok " if row["ok"] else "BAD"
        print(f"{mark} {case.id} {case.message[:60]!r} → {[p['key'] + ': ' + p['fact'] for p in row['proposed']]}"
              f"{' dropped ' + str(row['dropped']) if row['dropped'] else ''}", flush=True)
    total_s = time.perf_counter() - t0
    pos = [r for r in rows if r["expected"]]
    neg = [r for r in rows if not r["expected"]]
    proposed = [(p["key"], r["expected"]) for r in pos for p in r["proposed"]]
    key_ok = sum(1 for k, exp in proposed if k in exp)
    times = [r["ms"] for r in rows if r["ms"] is not None]
    summary = {
        "should_propose": f"{sum(r['ok'] for r in pos)}/{len(pos)}",
        "should_not": f"{sum(r['ok'] for r in neg)}/{len(neg)}",
        "key_accuracy": f"{key_ok}/{len(proposed)}",
        "dropped_by_checks": sum(len(r["dropped"]) for r in rows),
        "model_calls": len(times),
        "median_ms": round(statistics.median(times)) if times else None,
        "max_ms": max(times) if times else None,
        "total_s": round(total_s, 1),
    }
    RESULTS.mkdir(parents=True, exist_ok=True)
    path = RESULTS / f"memory_{time.strftime('%Y%m%d_%H%M%S')}.json"
    path.write_text(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n| should propose | should not | key accuracy | dropped by checks | model calls | median | max | total |")
    print("|---|---|---|---|---|---|---|---|")
    s = summary
    print(f"| {s['should_propose']} | {s['should_not']} | {s['key_accuracy']} | {s['dropped_by_checks']} | "
          f"{s['model_calls']} | {s['median_ms']} ms | {s['max_ms']} ms | {s['total_s']} s |")
    print(f"\n{path}")
    return 0 if all(r["ok"] for r in rows) else 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    sys.exit(main())
