"""A broker report's sales as lots, checked against the totals the broker printed."""

from __future__ import annotations

import re

from ai.extract.cells import Row
from ai.invest.money import iso_date, paise
from ai.invest.pnl_profile import PnlProfile, amounts, cell, quantity
from ai.invest.pnl_tables import LONG, SHORT, Table
from ai.values import is_date_like

GAIN_WORDS = re.compile(r"profit|gain|p&l|pnl|p/l", re.I)
SPECULATIVE = re.compile(r"intraday|speculat", re.I)


def lots(table: Table, p: PnlProfile, asset_class: str = "listed_equity") -> list[dict]:
    out = []
    header = table.header
    for i in table.lot_rows:
        row = table.rows[i]
        cost, proceeds, gain = amounts(p, header, row)
        if gain is None and cost is not None and proceeds is not None:
            gain = proceeds - cost
        out.append({
            "asset_class": asset_class,
            "isin": (cell(header, row, p.isin_column) or "").strip() or None,
            "name": cell(header, row, p.name_column),
            "buy_date": iso_date(cell(header, row, p.buy_date_column)),
            "sell_date": iso_date(cell(header, row, p.sell_date_column)),
            "units": quantity(cell(header, row, p.quantity_column)),
            "cost_paise": cost,
            "proceeds_paise": proceeds,
            "fmv_2018_paise": paise(cell(header, row, p.fmv_column)) if p.fmv_column else None,
            "expenses_paise": None,  # the broker's profit is before charges; STT is never deductible
            "gain_paise": gain,  # as printed, else sell − buy
            "statement_term": table.term_of_row.get(i),  # the section's label: for the check, not for tax
            "row": i + 1,
        })
    return out


def statement_totals(rows: list[Row]) -> dict:
    """{stcg_paise, ltcg_paise, speculative_paise}: the first labelled summary line for each, or None."""
    found: dict[str, int | None] = {"stcg_paise": None, "ltcg_paise": None, "speculative_paise": None}
    for row in rows:
        if any(c and is_date_like(c) for c in row):
            continue  # a lot row, not a summary line
        label = next((c for c in row if c and paise(c) is None), None)
        value = next((paise(c) for c in row if c and paise(c) is not None), None)
        if label is None or value is None or not GAIN_WORDS.search(label):
            continue
        key = ("speculative_paise" if SPECULATIVE.search(label) else
               "stcg_paise" if SHORT.search(label) else "ltcg_paise" if LONG.search(label) else None)
        if key and found[key] is None:
            found[key] = value
    return found


def checks(found: list[dict], totals: dict) -> list[dict]:
    out = [{"name": "lots found", "ok": bool(found)}]
    gains = [x["gain_paise"] for x in found]
    if None in gains:
        out.append({"name": "every lot has a buy and a sell amount", "ok": False})
        return out
    labelled = all(x["statement_term"] for x in found)
    st, lt = totals["stcg_paise"], totals["ltcg_paise"]
    if labelled:
        short = sum(x["gain_paise"] for x in found if x["statement_term"] == "short")
        long_ = sum(x["gain_paise"] for x in found if x["statement_term"] == "long")
        if st is not None:
            out.append({"name": "short-term lots add up to the statement's short-term total", "ok": short == st})
        if lt is not None:
            out.append({"name": "long-term lots add up to the statement's long-term total", "ok": long_ == lt})
    elif st is not None or lt is not None:
        out.append({"name": "lots add up to the statement's short- + long-term totals",
                    "ok": sum(gains) == (st or 0) + (lt or 0)})
    if st is None and lt is None:
        out.append({"name": "statement totals found (nothing to check the lots against)", "ok": False})
    return out
