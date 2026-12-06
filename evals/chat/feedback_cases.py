"""Disliked answers that were rewritten as test questions on the Chat page's Feedback panel.

Node adds them to feedback_cases.jsonl. A line can also get an "amounts_sql" by hand: its first row holds the amounts (in
paise) the answer must state.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from evals.chat.questions import Q

CASES = Path(__file__).with_name("feedback_cases.jsonl")


def gold_amounts(sql: str, db: Path) -> list[int]:
    """Paise from the first row of a read-only SELECT on the synthetic app.db (never the user's)."""
    if not sql.lstrip().lower().startswith(("select", "with")):
        raise ValueError(f"amounts_sql must be a SELECT: {sql[:60]}")
    if not db.exists():
        raise FileNotFoundError(f"{db} is missing: run `npm run seed:synthetic` (server/) first")
    con = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)
    try:
        row = con.execute(sql).fetchone()
    finally:
        con.close()
    if not row:
        raise ValueError(f"amounts_sql returned no row: {sql[:60]}")
    return [abs(int(v)) for v in row if isinstance(v, int) and v != 0]


def load(path: Path = CASES, db: Path | None = None) -> list[Q]:
    if not path.exists():
        return []
    qs = []
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        c = json.loads(line)
        amounts = gold_amounts(c["amounts_sql"], db) if c.get("amounts_sql") and db else []
        if c.get("amounts_sql") and db is None:
            raise ValueError(f"{path.name} line {n}: amounts_sql needs the synthetic app.db")
        qs.append(Q(c["id"], c["question"], c["skill"], amounts=amounts, names=list(c.get("names", [])),
                    absent=list(c.get("absent", [])), refuse=bool(c.get("refuse")),
                    no_advice=bool(c.get("no_advice"))))
    return qs
