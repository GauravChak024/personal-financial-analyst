"""The made-up tax year with a known answer, worked out here independently of the app.

Writes a Form 16, a mutual-fund statement, a broker P&L, and expected.json with the tax still due. Sales are matched first
in, first out; stamp duty counts as cost; shares bought before 2018 use the January 2018 price.

Run: python -m evals.synthetic.tax_year [--seed 7]
"""

from __future__ import annotations

import argparse
import json
from datetime import date
from decimal import Decimal
from pathlib import Path

from dateutil.relativedelta import relativedelta

from evals.synthetic.cas_sample import FUNDS, all_transactions, sample_cas
from evals.synthetic.cas_writer import write_cas
from evals.synthetic.form16_samples import SAMPLES
from evals.synthetic.form16_writer import write_form16
from evals.synthetic.pnl_sample import LOTS
from evals.synthetic.pnl_writer import write_zerodha_like
from evals.tax.reference import Case, compute, load_pack

TAX_YEAR = "2025-26"
FY = ("2025-04-01", "2026-03-31")
ASSET_CLASS = {"ppfas": "equity_mf", "axis_elss": "equity_mf", "hdfc_liquid": "specified_mf"}


def paise(rupees: Decimal) -> int:
    return int((rupees * 100).to_integral_value())


def contract_transactions() -> dict[str, list[dict]]:
    """The generated MF transactions in `/extract-cas`'s shape (what Node's FIFO receives), per fund."""
    out: dict[str, list[dict]] = {}
    for fund, txns in all_transactions().items():
        out[fund] = [{"date": t.date.isoformat(), "units": float(t.units) if t.units is not None else None,
                      "amount_paise": paise(t.amount) if t.amount is not None else None,
                      "type": "stamp_duty" if t.units is None else "purchase" if t.units > 0 else "redemption"}
                     for t in txns]
    return out


def fifo(transactions: list[dict]) -> list[dict]:
    """Step 1 for one folio + scheme: [{buy_date, sell_date, units, cost_paise, proceeds_paise}]. Units in
    thousandths (statements print 3 decimals); every redemption in the synthetic year consumes whole lots."""
    queue: list[dict] = []
    out = []
    for t in transactions:
        milli = round(abs(t["units"] or 0) * 1000)
        amount = abs(t["amount_paise"] or 0)
        if t["type"] == "stamp_duty":
            next(q for q in reversed(queue) if q["buy_date"] == t["date"])["cost"] += amount
        elif t["type"] == "purchase":
            queue.append({"buy_date": t["date"], "units": milli, "cost": amount})
        elif t["type"] == "redemption":
            left, proceeds_left = milli, amount
            while left > 0:
                lot = queue.pop(0)
                if lot["units"] > left:
                    raise ValueError("a redemption splits a lot; the synthetic year sells whole lots only")
                proceeds = proceeds_left if lot["units"] == left else round(amount * lot["units"] / milli)
                out.append({"buy_date": lot["buy_date"], "sell_date": t["date"], "units": lot["units"] / 1000,
                            "cost_paise": lot["cost"], "proceeds_paise": proceeds})
                left -= lot["units"]
                proceeds_left -= proceeds
    return out


def mf_lots() -> list[dict]:
    return [{"source": "cas", "asset_class": ASSET_CLASS[fund], "name": FUNDS[fund]["name"],
             **{**lot, "buy_date": date.fromisoformat(lot["buy_date"]), "sell_date": date.fromisoformat(lot["sell_date"])}}
            for fund, txns in contract_transactions().items() for lot in fifo(txns)]


def share_lots() -> list[dict]:
    return [{"source": "broker_pnl", "asset_class": "listed_equity", "name": x.symbol, "buy_date": x.buy_date,
             "sell_date": x.sell_date, "units": float(x.quantity), "cost_paise": paise(x.buy_value),
             "proceeds_paise": paise(x.sell_value),
             "fmv_2018_paise": paise(x.fmv_value) if x.fmv_value is not None else None} for x in LOTS]


def _entry(pack: dict, asset_class: str, sell: date) -> dict:
    s = sell.isoformat()
    return next(e for e in pack["capital_gains"] if e["asset_class"] == asset_class
                and e["effective"]["from"] <= s and (e["effective"]["to"] or "9999-12-31") >= s)


def classify(pack: dict, lot: dict) -> dict:
    """Steps 2–3: grandfathering, term and head for one lot (from the pack entry)."""
    e = _entry(pack, lot["asset_class"], lot["sell_date"])
    cost = lot["cost_paise"]
    gf = e.get("grandfathering")
    if gf and lot["buy_date"].isoformat() < gf["acquired_before"] and lot.get("fmv_2018_paise") is not None:
        cost = max(cost, min(lot["fmv_2018_paise"], lot["proceeds_paise"]))
    cutoff = e.get("acquired_on_or_after")
    if cutoff and lot["buy_date"].isoformat() < cutoff:
        raise ValueError("a lot older than the specified-MF cut-off is not in the synthetic year")
    months = e.get("long_term_after_months")
    long_term = months is not None and lot["sell_date"] > lot["buy_date"] + relativedelta(months=months)
    block = e["ltcg"] if long_term else e["stcg"]
    head = {"111A": "stcg_111a", "112A": "ltcg_112a"}.get(block["section"] or "", "slab")
    return {**lot, "taxable_cost_paise": cost, "gain_paise": lot["proceeds_paise"] - cost,
            "term": "long" if long_term else "short", "section": block["section"], "head": head}


def interest(truth_path: Path) -> tuple[int, int]:
    """Savings interest credited in the tax year (category "Interest") and how many credits."""
    rows = [json.loads(x) for x in truth_path.read_text(encoding="utf-8").splitlines()]
    hits = [r for r in rows if r["category"] == "Interest" and FY[0] <= r["when"][:10] <= FY[1]]
    return sum(r["amount_paise"] for r in hits), len(hits)


def expected(truth_path: Path) -> dict:
    pack = load_pack(TAX_YEAR)
    form16 = SAMPLES["new_regime"].fields()
    lots = [classify(pack, x) for x in mf_lots() + share_lots()
            if FY[0] <= x["sell_date"].isoformat() <= FY[1]]
    heads = {h: sum(x["gain_paise"] for x in lots if x["head"] == h) for h in ("stcg_111a", "ltcg_112a", "slab")}
    if heads["stcg_111a"] < 0 or heads["ltcg_112a"] < 0:
        raise ValueError("a head is a net loss: the synthetic year assumes no cross-head set-off")
    savings, credits = interest(truth_path)
    case = Case(regime=form16["regime"], salary_gross=form16["gross_salary_paise"],
                professional_tax=SAMPLES["new_regime"].professional_tax, savings_interest=savings,
                other_income=heads["slab"], stcg_111a=heads["stcg_111a"], ltcg_112a=heads["ltcg_112a"],
                tds=form16["tds_total_paise"])
    result = compute(pack, case)
    reg = pack["regimes"][case.regime]
    return {
        "tax_year": TAX_YEAR, "pack_version": pack.get("pack_version"), "regime": case.regime,
        "age_band": case.age_band,
        "pack_values_used": {"slabs": reg["slabs"], "standard_deduction_salary": reg["standard_deduction_salary"],
                             "rebate": {k: reg["rebate"][k] for k in ("max_total_income", "max_rebate")},
                             "cess_pct": pack["cess"]["rate_pct"], "rounding": pack["rounding"],
                             "capital_gains": [{k: e.get(k) for k in ("asset_class", "long_term_after_months", "stcg",
                                                                      "ltcg", "acquired_on_or_after")}
                                               for e in pack["capital_gains"]
                                               if e["asset_class"] in ("listed_equity", "equity_mf", "specified_mf")
                                               and e["effective"]["to"] is None]},
        "inputs": {
            "salary_gross_paise": {"value": case.salary_gross, "source": "form16.pdf Part B line 1(d)"},
            "savings_interest_paise": {"value": savings, "source": f"{credits} 'Interest' credits in the seed's bank "
                                                                   "year (truth.jsonl), FY 2025-26"},
            "stcg_111a_paise": {"value": heads["stcg_111a"], "source": "cas.pdf + broker_pnl.xlsx lots (111A)"},
            "ltcg_112a_paise": {"value": heads["ltcg_112a"], "source": "cas.pdf + broker_pnl.xlsx lots (112A, gross)"},
            "stcg_slab_paise": {"value": heads["slab"], "source": "cas.pdf specified-MF lots (slab rate)"},
            "tds_paise": {"value": case.tds, "source": "form16.pdf Part A total tax deducted"},
        },
        "lots": [{**x, "buy_date": x["buy_date"].isoformat(), "sell_date": x["sell_date"].isoformat()} for x in lots],
        "working": result,
        "total_tax_paise": result["total_tax"],
        "shortfall_paise": result["payable"],
    }


def write(out: Path, truth_path: Path) -> dict:
    """All documents + expected.json into out/tax/. Returns the expected answer."""
    tax = out / "tax"
    tax.mkdir(parents=True, exist_ok=True)
    write_form16(tax / "form16.pdf", SAMPLES["new_regime"])
    write_cas(tax / "cas.pdf", sample_cas())
    write_zerodha_like(tax / "broker_pnl.xlsx", intraday=False)
    answer = expected(truth_path)
    (tax / "expected.json").write_text(json.dumps(answer, indent=2, ensure_ascii=False), encoding="utf-8")
    return answer


def main() -> None:
    from evals.lib.synthetic import ensure_synthetic

    ap = argparse.ArgumentParser(description="Write the made-up tax year")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    out = args.out or ensure_synthetic(args.seed)
    truth = out / "truth.jsonl" if (out / "truth.jsonl").exists() else ensure_synthetic(args.seed) / "truth.jsonl"
    answer = write(out, truth)
    w = answer["working"]
    print(f"wrote {out / 'tax'}: total income ₹{w['total_income'] / 100:,.2f}, tax ₹{answer['total_tax_paise'] / 100:,.2f}, "
          f"TDS ₹{answer['inputs']['tds_paise']['value'] / 100:,.2f}, shortfall ₹{answer['shortfall_paise'] / 100:,.2f}")


if __name__ == "__main__":
    main()
