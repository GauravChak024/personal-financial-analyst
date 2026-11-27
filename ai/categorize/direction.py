"""Which categories fit the money's direction: money out can't be income, money in can't be spending."""

from __future__ import annotations

from collections.abc import Sequence

from ai.categorize.schemas import Category

OUT_KINDS = {"expense", "investment", "other"}
IN_KINDS = {"income", "investment", "other"}


def fits(category: Category, amount_paise: int) -> bool:
    if category.kind is None:
        return True
    return category.kind in (OUT_KINDS if amount_paise < 0 else IN_KINDS)


def allowed(categories: Sequence[Category], amount_paise: int) -> list[Category]:
    return [c for c in categories if fits(c, amount_paise)]
