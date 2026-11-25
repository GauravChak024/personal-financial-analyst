"""Checks a layout with arithmetic: each balance must follow from the one before.

If the model's answer fails and exactly one other assignment of the columns works, that one is used.
"""

from __future__ import annotations

from itertools import permutations

from ai.extract.cells import Row
from ai.layout.detect import Facts
from ai.layout import detect
from ai.layout.profile import LayoutProfile
from ai.values import amount

PASS_SHARE = 0.9
MIN_ROWS = 3


def check_and_repair(p: LayoutProfile, facts: Facts, rows: list[Row]) -> tuple[LayoutProfile, str | None]:
    """Returns the profile to use and a note when the check changed or couldn't confirm it."""
    date_idx = facts.column(p.date_column).index  # type: ignore[union-attr]
    txns = [rows[i] for i in facts.record_rows if date_idx < len(rows[i]) and rows[i][date_idx]]
    if p.balance_column is None or len(txns) < MIN_ROWS:
        return p, None
    if _share(p, facts, txns) >= PASS_SHARE:
        return p, None
    passing = [c for c in _alternatives(p, facts) if _share(c, facts, txns) >= PASS_SHARE]
    if len(passing) == 1:
        fixed = passing[0]
        return fixed, (f"balance check corrected the amount columns: debit={fixed.debit_column!r}, "
                       f"credit={fixed.credit_column!r}, amount={fixed.amount_column!r}, "
                       f"balance={fixed.balance_column!r}")
    return p, "balance check could not confirm the amount columns on the sample"


def search(facts: Facts, rows: list[Row]) -> LayoutProfile | None:
    """Code-only layout: the unique assignment of amount columns that makes the running balance add up, if any."""
    dates = [c for c in facts.columns if c.kind == "date" and c.name and c.date_formats]
    texts = [c for c in facts.columns if c.kind == "text" and c.name]
    if not dates or not texts:
        return None
    date_col = dates[0]
    txns = [rows[i] for i in facts.record_rows if date_col.index < len(rows[i]) and rows[i][date_col.index]]
    if len(txns) < MIN_ROWS:
        return None
    narration = max(texts, key=lambda c: _mean_len(txns, c.index))
    money = [c.name for c in facts.columns if c.kind == "amount" and c.name]
    maybe = money + [c.name for c in facts.columns if c.kind == "empty" and c.name]  # empty in the sample
    styles = [facts.amount_style] if facts.amount_style else ["debit_credit_columns", "signed_amount",
                                                              "amount_with_dr_cr_suffix"]
    multiline = detect.has_continuation_rows(rows, facts.header_index, date_col.index, narration.index)

    def make(style: str, debit: str | None, credit: str | None, amt: str | None, balance: str) -> LayoutProfile:
        return LayoutProfile(
            header_line=facts.header_index + 1, date_column=date_col.name,
            date_format=date_col.date_formats[0],  # type: ignore[arg-type]
            narration_column=narration.name, number_format=facts.number_format,  # type: ignore[arg-type]
            multiline_narration=multiline, amount_style=style,  # type: ignore[arg-type]
            debit_column=debit, credit_column=credit, amount_column=amt, balance_column=balance)

    candidates: list[LayoutProfile] = []
    for style in styles:
        if style == "debit_credit_columns":
            candidates += [make(style, d, c, None, b) for d, c, b in permutations(maybe, 3)
                           if b in money and (d in money or c in money)]
        else:
            candidates += [make(style, None, None, a, b) for a, b in permutations(money, 2)]
    passing = [p for p in candidates if _share(p, facts, txns) >= PASS_SHARE]
    return passing[0] if len(passing) == 1 else None


def _mean_len(rows: list[Row], index: int) -> float:
    vals = [len(v) for r in rows if index < len(r) and (v := r[index])]
    return sum(vals) / len(vals) if vals else 0.0


def _alternatives(p: LayoutProfile, facts: Facts) -> list[LayoutProfile]:
    money = [c.name for c in facts.columns if c.kind == "amount" and c.name]
    out = []
    if p.amount_style == "debit_credit_columns":
        for d, c, b in permutations(money, 3):
            out.append(p.model_copy(update={"debit_column": d, "credit_column": c, "balance_column": b}))
    else:
        for a, b in permutations(money, 2):
            out.append(p.model_copy(update={"amount_column": a, "balance_column": b}))
    return [x for x in out if x != p]


def _share(p: LayoutProfile, facts: Facts, txns: list[Row]) -> float:
    bal = [_paise(_get(r, facts, p.balance_column)) for r in txns]
    delta = [_delta(r, facts, p) for r in txns]
    pairs = len(txns) - 1
    up = sum(1 for i in range(1, len(txns)) if None not in (bal[i], bal[i - 1], delta[i])
             and bal[i] == bal[i - 1] + delta[i])  # type: ignore[operator]
    down = sum(1 for i in range(1, len(txns)) if None not in (bal[i], bal[i - 1], delta[i - 1])
               and bal[i - 1] == bal[i] + delta[i - 1])  # type: ignore[operator]
    return max(up, down) / pairs


def _delta(r: Row, facts: Facts, p: LayoutProfile) -> int | None:
    if p.amount_style == "debit_credit_columns":
        out, inn = _get(r, facts, p.debit_column), _get(r, facts, p.credit_column)
        a, b = _paise(out) if out else 0, _paise(inn) if inn else 0
        return None if a is None or b is None else b - a
    value = _get(r, facts, p.amount_column)
    v = _paise(value)
    if v is None:
        return None
    if p.amount_style == "amount_with_dr_cr_suffix":
        shape = amount(value)
        return -abs(v) if shape and shape.suffix == "dr" else abs(v)
    return v


def _get(r: Row, facts: Facts, name: str | None) -> str | None:
    col = facts.column(name)
    return r[col.index] if col is not None and col.index < len(r) else None


def _paise(value: str | None) -> int | None:
    shape = amount(value)
    if shape is None:
        return None
    return -shape.paise if shape.negative else shape.paise
