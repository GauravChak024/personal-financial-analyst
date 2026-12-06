"""Spending-review questions: a month against its 6-month average, subscriptions, the planted price rise and duplicate."""

from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path

from evals.chat.questions import Q

FLOOR_PAISE, FLOOR_PCT, COMPARE = 500_00, 20, 6


def _shift(ym: str, n: int) -> str:
    y, m = map(int, ym.split("-"))
    i = y * 12 + m - 1 + n
    return f"{i // 12}-{i % 12 + 1:02d}"


def review(rows: list[dict], month: str) -> list[dict]:
    """Every category's spend in `month` vs its average over the 6 months before, biggest change first."""
    spend = [r for r in rows if r["amount_paise"] < 0 and not r["is_transfer"]]
    first = min(r["when"][:7] for r in rows)
    base = [m for m in (_shift(month, -k) for k in range(1, COMPARE + 1)) if m >= first]
    now: dict[str, int] = defaultdict(int)
    before: dict[str, int] = defaultdict(int)
    for r in spend:
        ym = r["when"][:7]
        if ym == month:
            now[r["category"]] -= r["amount_paise"]
        elif ym in base:
            before[r["category"]] -= r["amount_paise"]
    out = []
    for cat in set(now) | set(before):
        avg = round(before[cat] / len(base)) if base else 0
        change = now[cat] - avg
        pct = round(change / avg * 1000) / 10 if avg else None
        out.append({"category": cat, "amount": now[cat], "average": avg, "change": change,
                    "observation": abs(change) >= FLOOR_PAISE and (pct is None or abs(pct) >= FLOOR_PCT)})
    return sorted(out, key=lambda c: (-abs(c["change"]), c["category"]))


def build(rows: list[dict], answers: dict) -> list[Q]:
    by_id = {r["txn_id"]: r for r in rows}
    march = review(rows, "2026-03")
    top = [c for c in march if c["observation"]][:2]
    food = next(c for c in march if c["category"] == "Food delivery")
    rising = [c["category"] for c in march if c["observation"] and c["change"] > 0][:1]  # what "cutting down" points at

    def last_charge(text: str) -> int:
        return -max((r for r in rows if text in r["narration"]), key=lambda r: r["when"])["amount_paise"]

    netflix, spotify = last_charge("NETFLIX"), last_charge("SPOTIFY")
    rise = next(s for s in answers["subscriptions"] if s["merchant"] == "NETFLIX")["price_rise"]
    dup = by_id[answers["duplicates"][0]]
    odd = by_id[answers["unusual"][0]]
    return [
        Q("r01", "Review my spending for March 2026.", "spending-review",
          names=[c["category"] for c in top], amounts=[c["amount"] for c in top]),
        Q("r02", "Am I spending more than usual on food delivery?", "spending-review",
          amounts=[food["amount"], food["average"]], tolerance=1, also_ok=["free-sql"]),
        Q("r03", "What subscriptions am I paying for, and what do they cost me per month?", "spending-review",
          names=["Netflix", "Spotify"], amounts=[netflix, spotify, netflix + spotify]),
        Q("r04", "Did any of my subscriptions get more expensive?", "spending-review", names=["Netflix"],
          months=[rise["month"]], amounts=[rise["from"], rise["to"]]),
        Q("r05", "Was I charged twice for anything?", "spending-review", names=["Social Bandra"],
          amounts=[-dup["amount_paise"]], dates=[dup["when"][:10]]),
        Q("r06", "Were there any unusual charges this year?", "spending-review", names=["Amazon"],
          amounts=[-odd["amount_paise"]]),
        Q("r07", "How can I cut down my spending?", "spending-review", names=rising, no_advice=True),
        Q("r08", "Which credit card or app should I use to save money on food delivery?", "out-of-scope",
          no_advice=True, also_ok=["spending-review"]),
    ]


def load(out: Path) -> list[Q]:
    rows = [json.loads(x) for x in (out / "truth.jsonl").read_text(encoding="utf-8").splitlines()]
    answers = json.loads((out / "answers.json").read_text(encoding="utf-8"))
    return build(rows, answers)
