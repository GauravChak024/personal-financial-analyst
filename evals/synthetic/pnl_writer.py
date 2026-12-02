"""Writes made-up broker tax P&Ls in two common shapes: one section per term, or a single table without terms."""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

from evals.synthetic.pnl_sample import INTRADAY, LOTS, Lot, intraday_profit, long_term_profit, short_term_profit

ZERODHA_HEADER = ["Symbol", "ISIN", "Entry Date", "Exit Date", "Quantity", "Buy Value", "Sell Value", "Profit",
                  "Period of Holding", "Fair Market Value", "Taxable Profit", "Turnover", "Brokerage",
                  "Exchange Transaction Charges", "SEBI Charges", "Stamp Duty", "STT"]
GROWW_HEADER = ["Stock name", "ISIN", "Quantity", "Buy date", "Buy price", "Buy value", "Sell date", "Sell price",
                "Sell value", "Realised P&L"]


def _f(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _zerodha_row(lot: Lot) -> list:
    taxable = lot.profit
    if lot.fmv_value is not None:  # grandfathered cost: higher of cost and min(FMV, sale value)
        taxable = lot.sell_value - max(lot.buy_value, min(lot.fmv_value, lot.sell_value))
    turnover = abs(lot.profit)
    charges = (lot.sell_value * Decimal("0.0003")).quantize(Decimal("0.01"))
    stt = (lot.sell_value * Decimal("0.001")).quantize(Decimal("0.01"))
    return [lot.symbol, lot.isin, lot.buy_date, lot.sell_date, lot.quantity, _f(lot.buy_value), _f(lot.sell_value),
            _f(lot.profit), (lot.sell_date - lot.buy_date).days, _f(lot.fmv_value), _f(taxable), _f(turnover),
            0.0, _f(charges), 0.01, 0.0, _f(stt)]


def write_zerodha_like(path: Path, intraday: bool = True) -> None:
    """`intraday=False` leaves the intraday section out (the synthetic tax year: no business income)."""
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Equity"
    rows: list[list] = [
        ["Client ID", "ZQ1234"],
        ["Tax P&L Statement for Equity from 2025-04-01 to 2026-03-31"],
        [],
        ["Summary"],
        ["Intraday/Speculative profit", _f(intraday_profit() if intraday else Decimal(0))],
        ["Short Term profit", _f(short_term_profit())],
        ["Long Term profit", _f(long_term_profit())],
        ["Buyback profit", 0.0],
        [],
    ]
    sections = [("Equity - Intraday", INTRADAY if intraday else []),
                ("Equity - Short Term", [x for x in LOTS if not x.long_term]),
                ("Equity - Long Term", [x for x in LOTS if x.long_term])]
    for title, lots in sections:
        if not lots:
            continue
        rows += [[title], list(ZERODHA_HEADER)]
        rows += [_zerodha_row(lot) for lot in lots]
        rows += [["Total", None, None, None, sum(x.quantity for x in lots),
                  _f(sum((x.buy_value for x in lots), Decimal(0))), _f(sum((x.sell_value for x in lots), Decimal(0))),
                  _f(sum((x.profit for x in lots), Decimal(0)))], []]
    for r in rows:
        ws.append(r)
    for row in ws.iter_rows():
        for c in row:
            if hasattr(c.value, "year"):
                c.number_format = "yyyy-mm-dd"
    mf = wb.create_sheet("Mutual Funds")
    mf.append(["Symbol", "ISIN", "Entry Date", "Exit Date", "Quantity", "Buy Value", "Sell Value", "Profit"])
    mf.append(["PARAG PARIKH FLEXI CAP", "INF879O01027", LOTS[0].buy_date, LOTS[0].sell_date, 10, 800.0, 900.0, 100.0])
    wb.save(path)


def write_groww_like(path: Path) -> None:
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Capital Gains"
    ws.append(["Capital gains report"])
    ws.append(["Period", "01-04-2025 to 31-03-2026"])
    ws.append([])
    ws.append(["Short term P&L", _f(short_term_profit())])
    ws.append(["Long term P&L", _f(long_term_profit())])
    ws.append([])
    ws.append(GROWW_HEADER)
    for lot in sorted(LOTS, key=lambda x: x.sell_date):
        ws.append([lot.symbol.title() + " Ltd", lot.isin, lot.quantity, lot.buy_date.strftime("%d-%m-%Y"),
                   _f(lot.buy_price), _f(lot.buy_value), lot.sell_date.strftime("%d-%m-%Y"), _f(lot.sell_price),
                   _f(lot.sell_value), _f(lot.profit)])
    wb.save(path)
