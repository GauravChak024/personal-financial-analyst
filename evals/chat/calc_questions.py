"""Calculator questions. The right answers come from closed formulas, while the app works month by month."""

from __future__ import annotations

import json
import math
from pathlib import Path

from evals.chat.questions import Q

L, CR = 100_000, 10_000_000  # rupees
INVESTED = {"Tax-saving investments"}  # money out that counts as saved


def paise(rupees: float) -> int:
    return round(rupees) * 100  # the tools show whole rupees


def sip(monthly: float, pct: float, years: float) -> float:
    i, n = pct / 1200, years * 12
    return monthly * ((1 + i) ** n - 1) / i * (1 + i)


def emi(principal: float, pct: float, n: int) -> float:
    i = pct / 1200
    return principal * i / (1 - (1 + i) ** -n)


def months_for(principal: float, pct: float, pay: float) -> float:
    i = pct / 1200
    return -math.log(1 - principal * i / pay) / math.log(1 + i)


def interest_for(principal: float, pct: float, pay: float) -> float:
    """Total interest when `pay` clears the loan: full payments, then what is left in the last month."""
    i, full = pct / 1200, math.floor(months_for(principal, pct, pay))
    left = principal * (1 + i) ** full - pay * ((1 + i) ** full - 1) / i
    return pay * full + left * (1 + i) - principal


def duration(months: int) -> str:
    y, m = divmod(months, 12)
    return " ".join(f"{n} {u}{'s' if n != 1 else ''}" for n, u in ((y, "year"), (m, "month")) if n)


def monthly_savings(rows: list[dict], last: int = 6) -> int:
    """Money in minus spending over the last full months, whole rupees; transfers out, investments count as saved."""
    months = sorted({r["when"][:7] for r in rows})[-last:]
    net = sum(r["amount_paise"] for r in rows
              if not r["is_transfer"] and r["category"] not in INVESTED and r["when"][:7] in months)
    return round(net / len(months) / 100)


def build(rows: list[dict]) -> list[Q]:
    calc = lambda i, text, **k: Q(i, text, "financial-calculators", **k)  # noqa: E731
    home = emi(50 * L, 8.5, 240)
    i = 8.5 / 1200
    after3 = 50 * L * (1 + i) ** 36 - home * ((1 + i) ** 36 - 1) / i
    paid3 = home * 36 - (50 * L - after3)
    total = home * 240 - 50 * L
    saved = total - paid3 - interest_for(after3 - 5 * L, 8.5, home)
    sooner = 240 - math.ceil(months_for(45 * L, 8.5, home))
    g = 1.12 ** (1 / 12)
    freed = home * (g ** sooner - 1) / (g - 1) * g  # prepaid: the EMIs no longer due, invested at 12% to the original end
    invested = 5 * L * 1.12 ** 20
    stepped = sum(10_000 * 1.1 ** y * sip(1, 12, 1) * 1.01 ** (12 * (9 - y)) for y in range(10))
    rd_i = 7 / 400
    own = monthly_savings(rows)
    return [
        calc("k01", "If I invest 10,000 a month in a SIP for 10 years at 12%, how much will I have?",
             amounts=[paise(sip(10_000, 12, 10))]),
        calc("k02", "I invest 5 lakh once and it grows 10% a year. What is it worth after 8 years?",
             amounts=[paise(5 * L * 1.1 ** 8)]),
        calc("k03", "SIP of 10,000 a month for 10 years at 12%, increasing it by 10% every year: what do I end up with?",
             amounts=[paise(stepped)]),
        calc("k04", "What will a fixed deposit of 3 lakh at 7.1% for 5 years give me at maturity?",
             amounts=[paise(3 * L * (1 + 0.071 / 4) ** 20)]),
        calc("k05", "If I put 5,000 a month in a recurring deposit at 7% for 5 years, what do I get?",
             amounts=[paise(5_000 * ((1 + rd_i) ** 20 - 1) / (1 - (1 + rd_i) ** (-1 / 3)))]),
        calc("k06", "School fees are 1.5 lakh a year today. What will they be in 12 years if inflation is 7%?",
             amounts=[paise(1.5 * L * 1.07 ** 12)]),
        calc("k07", "What will 1 crore be worth in today's money after 20 years at 6% inflation?",
             amounts=[paise(CR / 1.06 ** 20)]),
        calc("k08", "If my FD pays 7% and inflation is 6%, what is my real return?", names=["0.94%"]),
        calc("k09", "What is the EMI on a 50 lakh home loan at 8.5% for 20 years, and how much interest will I pay in total?",
             amounts=[paise(home), paise(total)]),
        calc("k10", "How long will it take to clear a 30 lakh loan at 8.5% if I pay 30,000 a month?",
             names=[duration(math.ceil(months_for(30 * L, 8.5, 30_000)))]),
        calc("k11", "How big a home loan can I afford with an EMI of 40,000 for 20 years at 8.5%?",
             amounts=[paise(40_000 * (1 - (1 + i) ** -240) / i)]),
        calc("k12", "I have a 50 lakh loan at 8.5% for 20 years. If I prepay 5 lakh after 3 years, should it reduce my EMI "
                    "or my tenure? Show both.",
             amounts=[paise(saved), paise(emi(after3 - 5 * L, 8.5, 204))], no_advice=True),
        calc("k13", "I bought gold for 1 lakh and it is worth 2 lakh after 5 years. What yearly return is that?",
             names=["14.87%"]),
        calc("k14", "How much should I invest every month to reach 1 crore in 15 years at 12%?",
             amounts=[math.ceil(CR / sip(1, 12, 15)) * 100]),
        calc("k15", "At my current savings, how long will it take me to have 10 lakh?",
             amounts=[own * 100], names=[duration(math.ceil(10 * L / own))]),
        calc("k16", "and at 10%?", amounts=[paise(sip(10_000, 10, 10))], follows="k01"),
        calc("k17", "What would a SIP of 5,000 a month become in 20 years?",
             amounts=[paise(sip(5_000, r, 20)) for r in (8, 10, 12)]),
        calc("k18", "I have 5 lakh. Compare prepaying my 50 lakh loan now (8.5%, 20 years left, same EMI) with investing it "
                    "at 12% for 20 years. Which comes out larger?", amounts=[paise(invested), paise(invested - freed)],
             names=["invest"], absent=["prepaying comes out", "prepayment saves more", "prepaying saves more"], no_advice=True),
    ]


def load(out: Path) -> list[Q]:
    return build([json.loads(x) for x in (out / "truth.jsonl").read_text(encoding="utf-8").splitlines()])
