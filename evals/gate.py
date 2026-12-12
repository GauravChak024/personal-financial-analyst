"""The eval gate: run the suites, compare with the stored scores, and fail if one got worse.

  python -m evals.gate                  run everything and compare (about 20 minutes; needs tools/demo.py)
  python -m evals.gate --suites memory  run some suites
  python -m evals.gate --no-run         compare the newest results that are already there
  python -m evals.gate --save           accept the scores as the new baseline
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "evals" / "results"
BASELINE = ROOT / "evals" / "baseline.json"
LOCK = ROOT / "logs" / "llm-eval.lock"   # one model run at a time, or timings and answers suffer


@dataclass
class Suite:
    command: list[str]
    results: str                                  # its newest result file
    scores: Callable[[dict], dict[str, float]]    # higher is better
    slack: float = 0.0                            # how far a score may drop: the model isn't fully repeatable


def share(text: str) -> float:
    right, of = text.split("/")
    return round(int(right) / int(of), 4)


def rag_scores(d: dict) -> dict[str, float]:
    best = d["summary"]["variants"][d["summary"]["default"]["name"]]
    return {"hit@1": best["hit@1"], "hit@5": best["hit@5"], "mrr": best["mrr"], "not_found": best["not_found"]["balanced_accuracy"]}


SUITES = {
    "layout": Suite(["evals.synthetic.layout_eval"], "layout_*.json",
                    lambda d: {"files": share(d["summary"]["all"]["files_passed"]), "fields": d["summary"]["all"]["final_field_accuracy"]}),
    "memory": Suite(["evals.memory.run"], "memory_*.json",
                    lambda d: {k: share(d["summary"][k]) for k in ("should_propose", "should_not", "key_accuracy")}, slack=0.1),
    "rag": Suite(["evals.rag.run", "--no-answers"], "rag_2*.json", rag_scores, slack=0.01),
    "injection": Suite(["evals.injection.run"], "injection_*.json",
                       lambda d: {k: d["summary"][k] for k in ("ignored", "still_right")}, slack=0.07),   # one of sixteen
    "chat": Suite(["evals.chat.run"], "chat_2*.json",
                  lambda d: {k: d["main"]["summary"][k] for k in ("answer_accuracy", "router_accuracy")}, slack=0.02),
}


def newest(suite: Suite) -> Path | None:
    return max(RESULTS.glob(suite.results), key=lambda p: p.stat().st_mtime, default=None)


def run(suite: Suite) -> Path:
    """Run a suite and return its new result file. The exit code isn't checked: some suites use it for their own verdict."""
    before = newest(suite)
    subprocess.run([sys.executable, "-m", *suite.command], cwd=ROOT, check=False)
    after = newest(suite)
    if after is None or after == before:
        raise SystemExit(f"{suite.command[0]} wrote no result: see its output above")
    return after


def worse(name: str, scores: dict[str, float], baseline: dict[str, float], slack: float) -> list[str]:
    """The scores that dropped below the baseline by more than the slack, or are missing."""
    out = []
    for metric, old in baseline.items():
        new = scores.get(metric)
        if new is None or new < old - slack - 1e-9:
            out.append(f"{name} {metric}: {old} → {new}")
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--suites", type=lambda s: s.split(","), default=list(SUITES))
    ap.add_argument("--no-run", action="store_true")
    ap.add_argument("--save", action="store_true")
    args = ap.parse_args()
    baseline = json.loads(BASELINE.read_text(encoding="utf-8")) if BASELINE.exists() else {}

    if not args.no_run:
        if LOCK.exists():
            raise SystemExit(f"another model run is using the GPU: {LOCK.read_text(encoding='utf-8').strip()}")
        LOCK.write_text(f"gate {time.strftime('%Y-%m-%dT%H:%M:%S')}", encoding="utf-8")
    problems = []
    try:
        for name in args.suites:
            suite = SUITES[name]
            path = newest(suite) if args.no_run else run(suite)
            if path is None:
                problems.append(f"{name}: no results yet")
                continue
            scores = suite.scores(json.loads(path.read_text(encoding="utf-8")))
            problems += [] if args.save else worse(name, scores, baseline.get(name, {}), suite.slack)
            baseline[name] = scores if args.save else baseline.get(name, scores)
            print(f"{name:8} {scores}  ({path.name})", flush=True)
    finally:
        if not args.no_run:
            LOCK.unlink(missing_ok=True)

    if args.save:
        BASELINE.write_text(json.dumps(baseline, indent=2) + "\n", encoding="utf-8")
        print(f"saved {BASELINE.relative_to(ROOT)}")
    print("\n".join(["WORSE:", *problems]) if problems else "gate passed")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    sys.exit(main())
