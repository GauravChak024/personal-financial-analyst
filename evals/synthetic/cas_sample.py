"""The made-up investor's mutual funds for 2025-26.

A monthly SIP with a redemption of exactly 13 whole lots, a tax-saving fund, and a debt fund sold in full. Only whole lots
are sold, so rounding can't differ between two implementations.
"""

from __future__ import annotations

import math
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from evals.synthetic.cas_writer import CAS, Scheme, Txn

TAX_YEAR = (date(2025, 4, 1), date(2026, 3, 31))
SINCE_INCEPTION = (date(2024, 4, 1), date(2026, 3, 31))  # what capital gains need: every purchase, for FIFO
STAMP_RATE = Decimal("0.00005")
Q3, Q2, Q4 = Decimal("0.001"), Decimal("0.01"), Decimal("0.0001")

FUNDS = {
    "ppfas": {"amc": "PPFAS Mutual Fund", "folio": "4410023 / 71", "code": "PP001ZG", "registrar": "CAMS",
              "name": "Parag Parikh Flexi Cap Fund - Direct Plan Growth", "isin": "INF879O01027",
              "nav0": Decimal("72.50"), "growth": 0.16},
    "axis_elss": {"amc": "Axis Mutual Fund", "folio": "91022871533", "code": "128TSDG", "registrar": "KFINTECH",
                  "name": "Axis ELSS Tax Saver Fund - Direct Growth", "isin": "INF846K01EW2",
                  "nav0": Decimal("88.40"), "growth": 0.12},
    "hdfc_liquid": {"amc": "HDFC Mutual Fund", "folio": "17734410 / 22", "code": "HLFGTN", "registrar": "CAMS",
                    "name": "HDFC Liquid Fund - Direct Plan - Growth Option", "isin": "INF179KB1HP9",
                    "nav0": Decimal("4750.00"), "growth": 0.07},
}
START = date(2024, 4, 1)
PPFAS_LOTS_REDEEMED = 13


def nav(fund: str, on: date) -> Decimal:
    """A smooth invented NAV path: compound growth plus a small wobble (equity only)."""
    f = FUNDS[fund]
    years = (on - START).days / 365
    wobble = 0.0 if fund == "hdfc_liquid" else 0.04 * math.sin(years * 7.0)
    value = float(f["nav0"]) * (1 + f["growth"]) ** years * (1 + wobble)
    return Decimal(str(value)).quantize(Q4, rounding=ROUND_HALF_UP)


def purchase(fund: str, on: date, gross: Decimal, label: str) -> list[Txn]:
    stamp = (gross * STAMP_RATE).quantize(Q2, rounding=ROUND_HALF_UP)
    invested = gross - stamp
    n = nav(fund, on)
    units = (invested / n).quantize(Q3, rounding=ROUND_HALF_UP)
    return [Txn(on, label, invested, units, n), Txn(on, "*** Stamp Duty ***", stamp, None, None)]


def redemption(fund: str, on: date, units: Decimal) -> Txn:
    n = nav(fund, on)
    return Txn(on, "Redemption", -(units * n).quantize(Q2, rounding=ROUND_HALF_UP), -units, n)


def _monthly(start: date, end: date, day: int):
    y, m = start.year, start.month
    while True:
        d = date(y, m, day)
        if d > end:
            return
        if d >= start:
            yield d
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def all_transactions() -> dict[str, list[Txn]]:
    """Every transaction since each fund was bought (the CAS shows only the period's; FIFO needs the history)."""
    ppfas: list[Txn] = []
    for i, d in enumerate(_monthly(date(2024, 4, 5), date(2026, 3, 31), 5), 1):
        ppfas += purchase("ppfas", d, Decimal(10000), f"Purchase - SIP - Instalment {i}")
    first_lots = [t for t in ppfas if t.units][:PPFAS_LOTS_REDEEMED]
    ppfas.append(redemption("ppfas", date(2026, 2, 10), sum((t.units or Decimal(0) for t in first_lots), Decimal(0))))
    ppfas.sort(key=lambda t: t.date)  # stable: a purchase's stamp duty row stays right after it

    elss = purchase("axis_elss", date(2025, 6, 16), Decimal(50000), "Purchase") + \
        purchase("axis_elss", date(2026, 1, 20), Decimal(100000), "Purchase")

    liquid = purchase("hdfc_liquid", date(2024, 6, 12), Decimal(200000), "Purchase")
    liquid.append(redemption("hdfc_liquid", date(2025, 11, 20), liquid[0].units or Decimal(0)))
    return {"ppfas": ppfas, "axis_elss": elss, "hdfc_liquid": liquid}


def sample_cas(period: tuple[date, date] = SINCE_INCEPTION) -> CAS:
    """The CAS for `period`. Since inception by default; with `TAX_YEAR` each scheme opens with the units held on
    1 Apr 2025 (an opening balance, as a period-only statement shows)."""
    schemes = []
    for fund, txns in all_transactions().items():
        f = FUNDS[fund]
        before = [t for t in txns if t.date < period[0]]
        during = [t for t in txns if period[0] <= t.date <= period[1]]
        schemes.append(Scheme(amc=f["amc"], folio=f["folio"], rta_code=f["code"], name=f["name"], isin=f["isin"],
                              transactions=during, nav_end=nav(fund, period[1]), registrar=f["registrar"],
                              prior=before))
    return CAS(period, schemes)
