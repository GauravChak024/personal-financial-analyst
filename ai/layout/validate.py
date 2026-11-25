"""Checks a layout against the sample: the columns exist and their values parse."""

from __future__ import annotations

from datetime import datetime

from ai.extract.cells import Row
from ai.layout.detect import Facts
from ai.layout.profile import LayoutProfile
from ai.values import amount

PARSE_SHARE = 0.9


class ProfileError(Exception):
    """The profile contradicts the header or the sample; the message says how (it is fed back to the model)."""


def check(p: LayoutProfile, facts: Facts, rows: list[Row]) -> None:
    roles = {"date_column": p.date_column, "narration_column": p.narration_column, "debit_column": p.debit_column,
             "credit_column": p.credit_column, "amount_column": p.amount_column, "balance_column": p.balance_column}
    for role, name in roles.items():
        if name is not None and facts.column(name) is None:
            raise ProfileError(f'{role} "{name}" is not a column of the header row')
    used = [n for n in roles.values() if n is not None]
    if len(used) != len(set(used)):
        raise ProfileError("the same column is used for two different meanings")
    if p.amount_style == "debit_credit_columns":
        if not (p.debit_column and p.credit_column) or p.amount_column:
            raise ProfileError("debit_credit_columns needs debit_column and credit_column, and amount_column null")
    elif not p.amount_column or p.debit_column or p.credit_column:
        raise ProfileError(f"{p.amount_style} needs amount_column, and debit_column and credit_column null")

    date_idx = facts.column(p.date_column).index  # type: ignore[union-attr]
    dated = [rows[i] for i in facts.record_rows if date_idx < len(rows[i]) and rows[i][date_idx]]
    if not dated:
        raise ProfileError(f'"{p.date_column}" has no dates under the header')
    ok = sum(1 for r in dated if _parses(r[date_idx], p.date_format))  # type: ignore[arg-type]
    if ok < PARSE_SHARE * len(dated):
        raise ProfileError(f'"{p.date_column}" values don\'t parse as {p.date_format}')

    for name in (p.debit_column, p.credit_column, p.amount_column, p.balance_column):
        col = facts.column(name)
        if col is not None and col.kind not in ("amount", "empty"):
            raise ProfileError(f'"{name}" does not hold amounts')
    if p.amount_style == "amount_with_dr_cr_suffix":
        col = facts.column(p.amount_column)
        values = [a for a in (amount(r[col.index]) for r in dated if col.index < len(r)) if a]  # type: ignore[union-attr]
        if not values or sum(1 for a in values if a.suffix) < PARSE_SHARE * len(values):
            raise ProfileError(f'"{p.amount_column}" values don\'t end in Dr/Cr')


def _parses(value: str, fmt: str) -> bool:
    try:
        datetime.strptime(value, fmt)
        return True
    except ValueError:
        return False
