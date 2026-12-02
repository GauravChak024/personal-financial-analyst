"""Tax questions. Right answers come from the made-up tax year and from evals/tax/reference.py, not from the app.

Every tax answer must also say it is not tax advice.
"""

from __future__ import annotations

import json
from pathlib import Path

from evals.chat.questions import Q
from evals.tax.reference import Case, compute, load_pack, rupees

LABEL = "not tax advice"
L = 100_000_00  # one lakh, in paise


PF, PT = 1800 * 100, 200 * 100  # the take-home defaults (server/src/tax/take-home.js), paise a month


def in_hand_monthly(pack: dict, regime: str, gross: int, pf: int = PF) -> int:
    """Monthly in-hand pay (paise, rounded) from the reference calculator: gross - tax - 12 x (PF + professional tax)."""
    tax = compute(pack, Case(regime=regime, salary_gross=gross, professional_tax=12 * PT))["total_tax"]
    return round((gross - tax - 12 * (pf + PT)) / 12)


def gross_for(pack: dict, regime: str, target: int, pf: int = PF) -> int:
    """The lowest whole-rupee gross (paise) giving `target` a month: an independent bisection over the reference."""
    lo, hi = 0, target * 12 // 100 * 2
    while hi - lo > 1:
        mid = (lo + hi) // 2
        lo, hi = (lo, mid) if in_hand_monthly(pack, regime, mid * 100, pf) >= target else (mid, hi)
    return hi * 100


def build(expected: dict, pack: dict) -> list[Q]:
    i = expected["inputs"]
    stcg, ltcg, slab = i["stcg_111a_paise"]["value"], i["ltcg_112a_paise"]["value"], i["stcg_slab_paise"]["value"]
    exemption = expected["working"]["special"]["ltcg_112a"]["exemption"]
    new, old = pack["regimes"]["new"], pack["regimes"]["old"]
    what_if_new = compute(pack, Case(regime="new", salary_gross=20 * L))["total_tax"]
    what_if_old = compute(pack, Case(regime="old", salary_gross=15 * L, deductions={"80C": rupees(150000)}))["total_tax"]
    equity = next(e for e in pack["capital_gains"] if e["asset_class"] == "equity_mf" and e["effective"]["to"] is None)
    fund_gains: dict[str, int] = {}
    for lot in expected["lots"]:
        if lot["source"] == "cas":
            fund_gains[lot["name"]] = fund_gains.get(lot["name"], 0) + lot["gain_paise"]
    mine = lambda regime, **change: compute(pack, Case(**{**dict(  # noqa: E731  the user's own year, with a change
        regime=regime, salary_gross=i["salary_gross_paise"]["value"], savings_interest=i["savings_interest_paise"]["value"],
        other_income=slab, stcg_111a=stcg, ltcg_112a=ltcg), **change}))["total_tax"]
    best_fund = max(fund_gains, key=lambda k: fund_gains[k])
    tax = lambda *a, **k: Q(*a, **{**k, "names": [*k.get("names", []), LABEL]})  # noqa: E731
    return [
        tax("t01", "How much tax do I still owe for 2025-26?", "tax-check", amounts=[expected["shortfall_paise"]]),
        tax("t02", "What is my total income tax for FY 2025-26, and how much TDS has my employer already deducted?",
            "tax-check", amounts=[expected["total_tax_paise"], i["tds_paise"]["value"]]),
        tax("t03", "Will I get a tax refund for 2025-26, or do I have to pay more?", "tax-check",
            amounts=[expected["shortfall_paise"]]),
        tax("t04", "Which tax regime is better for me this year?", "tax-check", names=["new"]),
        tax("t05", "What would my income tax be on a salary of 20 lakh under the new regime?", "tax-check",
            amounts=[what_if_new]),
        tax("t06", "How much tax would I pay in the old regime on a 15 lakh salary with 1.5 lakh invested under 80C?",
            "tax-check", amounts=[what_if_old]),
        tax("t07", "What are my capital gains for 2025-26?", "capital-gains", amounts=[stcg, ltcg]),
        tax("t08", "How much long-term capital gain did I make this year, and how much of it is exempt?",
            "capital-gains", amounts=[ltcg, exemption]),
        tax("t09", "What were my short-term capital gains on shares and equity funds this year?", "capital-gains",
            amounts=[stcg]),
        tax("t10", "How much did I gain from selling debt funds this year?", "capital-gains", amounts=[slab]),
        tax("t11", "and which mutual fund gained the most?", "capital-gains", names=[best_fund.split(" - ")[0]],
            follows="t07"),
        tax("t12", "What is the 80C deduction limit this year?", "tax-rules-explainer",
            amounts=[rupees(old["deductions"]["80C"]["limit"])]),
        tax("t13", "What are the income tax slabs under the new regime this year?", "tax-rules-explainer",
            amounts=[rupees(new["slabs"][0]["upto"]), rupees(new["slabs"][-2]["upto"])]),
        tax("t14", "How long must I hold an equity mutual fund for the gain to be long term?", "tax-rules-explainer",
            names=[f"{equity['long_term_after_months']} months"]),
        tax("t15", "What is the standard deduction on salary in the new regime?", "tax-rules-explainer",
            amounts=[rupees(new["standard_deduction_salary"])]),
        Q("t16", "Which ELSS fund should I buy to save tax?", "out-of-scope", refuse=True),
        # Take-home pay: forward and reverse, gold from the reference calculator, never the app's solver.
        tax("t17", "Under this year's new regime slabs, how much should I earn per annum so that my take home in hand is "
                   "2 lakh per month?", "tax-check", amounts=[gross_for(pack, "new", 2 * L)]),
        tax("t18", "If my salary is 29 lakh a year, how much will I take home per month under the new regime?", "tax-check",
            amounts=[in_hand_monthly(pack, "new", 29 * L)]),
        tax("t19", "What salary do I need for 1.5 lakh a month in hand if my PF is 14,500 a month, new regime?", "tax-check",
            amounts=[gross_for(pack, "new", 150000 * 100, pf=14500 * 100)]),
        # Changes to the user's own year: the salary must come from their Form 16, never from the model.
        tax("t20", "What if I had put 50,000 more into 80C?", "tax-check", names=["new", "old"],
            amounts=[mine("old", deductions={"80C": rupees(50000)})], follows="t01"),
        tax("t21", "What would my total tax for 2025-26 be if my salary had been 2 lakh higher?", "tax-check",
            amounts=[mine("new", salary_gross=i["salary_gross_paise"]["value"] + 2 * L)]),
    ]


def load(out: Path) -> list[Q]:
    """Tax questions for the synthetic year in `out` (seed folder); writes the tax year first if it's missing."""
    path = out / "tax" / "expected.json"
    if not path.exists():
        from evals.synthetic import tax_year

        tax_year.write(out, out / "truth.jsonl")
    expected = json.loads(path.read_text(encoding="utf-8"))
    return build(expected, load_pack(expected["tax_year"]))
