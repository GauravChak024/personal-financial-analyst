"""A second, deliberately small income-tax calculation, to check the app's engine against.

Every rate and limit comes from the rules pack; only the order of the steps is here. It refuses what it doesn't cover
(surcharge, marginal relief, dividends, senior-citizen deductions) instead of guessing.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class OutOfScope(Exception):
    """The case needs a rule this reference doesn't model."""


@dataclass
class Case:
    regime: str  # "new" | "old"
    age_band: str = "below_60"
    salary_gross: int = 0  # all money in paise
    exempt_allowances: int = 0
    professional_tax: int = 0
    savings_interest: int = 0
    other_income: int = 0  # other slab-rate income: deposit interest, specified-MF gains
    deductions: dict[str, int] = field(default_factory=dict)  # old regime: 80C, 80CCC, 80CCD(1), 80CCD(1B), 80D
    stcg_111a: int = 0
    ltcg_112a: int = 0
    tds: int = 0
    advance_tax: int = 0


def load_pack(tax_year: str) -> dict:
    return json.loads((ROOT / "rules" / f"{tax_year}.json").read_text(encoding="utf-8"))


def rupees(pack_value: float | int) -> int:
    """A pack value (whole rupees) in paise."""
    return round(pack_value * 100)


def round_to(paise: int, unit_rupees: int) -> int:
    """Sections 288A/288B: drop the paise, then to the nearest multiple of `unit_rupees` (a 5 rounds up)."""
    sign = -1 if paise < 0 else 1
    r = abs(paise) // 100
    rest = r % unit_rupees
    r = r - rest + (unit_rupees if rest * 2 >= unit_rupees else 0)
    return sign * r * 100


def slab_tax(income: int, slabs: list[dict]) -> int:
    tax, lower = 0, 0
    for s in slabs:
        upper = rupees(s["upto"]) if s["upto"] is not None else None
        band = (min(income, upper) if upper is not None else income) - lower
        if band <= 0:
            break
        tax += round(band * s["rate_pct"] / 100)
        if upper is None:
            break
        lower = upper
    return tax


def basic_exemption(slabs: list[dict]) -> int:
    zero = [s for s in slabs if s["rate_pct"] == 0]
    return rupees(zero[-1]["upto"]) if zero and slabs[0]["rate_pct"] == 0 else 0


def compute(pack: dict, c: Case) -> dict:
    """Every intermediate figure (paise), so a test or the generator's answer file can show its working."""
    reg = pack["regimes"][c.regime]
    slabs = reg["slabs"] if "slabs" in reg else reg["slabs_by_age"][c.age_band]
    left = c.salary_gross - (c.exempt_allowances if reg.get("exempt_allowances_allowed") else 0)
    std = min(rupees(reg["standard_deduction_salary"]), max(0, left)) if c.salary_gross else 0
    salary = left - std - (c.professional_tax if reg.get("professional_tax_allowed") else 0)
    normal_gti = salary + c.savings_interest + c.other_income
    ded = _deductions(reg, c, normal_gti) if c.regime == "old" else 0
    if c.regime == "new" and c.deductions:
        raise OutOfScope("new-regime deductions (80CCD(2), 80CCH) are not modelled")
    exact = normal_gti - ded + c.stcg_111a + c.ltcg_112a
    ti = round_to(exact, pack["rounding"]["total_income_to"])
    normal = normal_gti - ded + (ti - exact)
    if normal < 0:
        raise OutOfScope("negative normal income")
    s_tax = slab_tax(normal, slabs)
    special = _special(pack, c, max(0, basic_exemption(slabs) - normal))
    rb = reg["rebate"]
    rebate = 0
    if ti <= rupees(rb["max_total_income"]):
        on = s_tax + sum(v["tax"] for k, v in special.items() if k not in rb.get("not_against", []))
        rebate = min(rupees(rb["max_rebate"]), on)
    elif rb.get("marginal_relief") and ti - rupees(rb["max_total_income"]) < s_tax:
        raise OutOfScope("87A marginal relief")
    tax = s_tax + sum(v["tax"] for v in special.values()) - rebate
    if ti > rupees(reg["surcharge"][0]["above"]):
        raise OutOfScope("surcharge")
    cess = round(tax * pack["cess"]["rate_pct"] / 100)
    total = round_to(tax + cess, pack["rounding"]["tax_to"])
    return {"salary": salary, "standard_deduction": std, "normal_gti": normal_gti, "deductions": ded,
            "total_income": ti, "normal_income": normal, "slab_tax": s_tax, "special": special, "rebate": rebate,
            "tax_after_rebate": tax, "cess": cess, "total_tax": total,
            "payable": total - c.tds - c.advance_tax}


def _deductions(reg: dict, c: Case, normal_gti: int) -> int:
    lim = reg["deductions"]
    unknown = set(c.deductions) - {"80C", "80CCC", "80CCD(1)", "80CCD(1B)", "80D"}
    if unknown:
        raise OutOfScope(f"deductions {sorted(unknown)}")
    if c.age_band != "below_60" and (c.deductions or c.savings_interest):
        raise OutOfScope("senior-citizen deductions")
    d = c.deductions
    total = min(d.get("80C", 0) + d.get("80CCC", 0) + d.get("80CCD(1)", 0), rupees(lim["80C"]["limit"]))
    total += min(d.get("80CCD(1B)", 0), rupees(lim["80CCD(1B)"]["limit"]))
    total += min(d.get("80D", 0), rupees(lim["80D"]["self_limit"]))
    if c.savings_interest:
        total += min(c.savings_interest, rupees(lim["80TTA"]["limit"]))
    return min(total, normal_gti)


def _special(pack: dict, c: Case, unused_basic: int) -> dict:
    """{head: {gross, exemption, basic_adjusted, taxable, rate_pct, tax}} for 111A and 112A (listed equity entry
    effective on the year's last day)."""
    last_day = pack["period"]["to"]
    entry = next(e for e in pack["capital_gains"] if e["asset_class"] == "listed_equity"
                 and e["effective"]["from"] <= last_day and (e["effective"]["to"] or "9999") >= last_day)
    heads = {"stcg_111a": (c.stcg_111a, entry["stcg"], 0),
             "ltcg_112a": (c.ltcg_112a, entry["ltcg"], rupees(entry["ltcg"].get("exemption", 0)))}
    out: dict[str, dict] = {}
    for head, (gross, block, exemption) in sorted(heads.items(), key=lambda kv: -kv[1][1]["rate_pct"]):
        if gross < 0:
            raise OutOfScope("a net capital loss in a head (carry-forward)")
        ex = min(exemption, gross)
        basic = min(unused_basic, gross - ex) if block.get("uses_unused_basic_exemption") else 0
        unused_basic -= basic
        taxable = gross - ex - basic
        out[head] = {"gross": gross, "exemption": ex, "basic_adjusted": basic, "taxable": taxable,
                     "rate_pct": block["rate_pct"], "tax": round(taxable * block["rate_pct"] / 100)}
    return out
