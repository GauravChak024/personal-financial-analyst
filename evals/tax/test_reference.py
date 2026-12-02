"""The reference calculation against examples worked out by hand."""

from __future__ import annotations

from pathlib import Path

import pytest

from evals.tax.reference import Case, OutOfScope, compute, load_pack, round_to

PACKS = sorted(p.stem for p in (Path(__file__).resolve().parents[2] / "rules").glob("*.json"))
RESULT_KEYS = {"total_income": "total_income", "slab_tax": "slab_tax", "rebate": "rebate", "cess": "cess",
               "total_tax": "total_tax"}


def case_from(test_input: dict) -> Case:
    """A pack test's calc input (rupees) → a reference Case (paise)."""
    p = lambda v: round(v * 100)  # noqa: E731
    sal, oth, cg = test_input.get("salary", {}), test_input.get("other_income", {}), test_input.get("capital_gains", {})
    unknown = set(cg) - {"stcg_111a", "ltcg_112a"} | (set(oth) - {"other", "savings_interest", "deposit_interest"})
    if unknown or test_input.get("house_property") or "by_rate" in cg:
        raise OutOfScope(f"inputs {sorted(unknown)}")
    return Case(regime=test_input["regime"], age_band=test_input.get("age_band", "below_60"),
                salary_gross=p(sal.get("gross", 0)), exempt_allowances=p(sal.get("exempt_allowances", 0)),
                professional_tax=p(sal.get("professional_tax", 0)), savings_interest=p(oth.get("savings_interest", 0)),
                other_income=p(oth.get("other", 0)) + p(oth.get("deposit_interest", 0)),
                deductions={k: p(v) for k, v in test_input.get("deductions", {}).items() if v},
                stcg_111a=p(cg.get("stcg_111a", 0)), ltcg_112a=p(cg.get("ltcg_112a", 0)),
                tds=p(test_input.get("tds", 0)), advance_tax=p(test_input.get("advance_tax", 0)))


def golden(year: str):
    pack = load_pack(year)
    for t in pack["tests"]:
        if t["input"].get("regime") in ("new", "old"):
            yield pytest.param(pack, t, id=f"{year}: {t['name'][:70]}")


@pytest.mark.parametrize("pack,test", [x for y in PACKS for x in golden(y)])
def test_pack_golden_cases(pack, test):
    try:
        got = compute(pack, case_from(test["input"]))
    except OutOfScope as e:
        pytest.skip(f"out of the reference's scope: {e}")
    got["special_tax"] = sum(v["tax"] for v in got["special"].values())
    for key, want in test["expected"].items():
        if key in RESULT_KEYS or key == "special_tax":
            assert got[RESULT_KEYS.get(key, key)] == round(want * 100), key


def test_rounding_288a_288b():
    assert round_to(1234_99, 10) == 1230_00 and round_to(1235_00, 10) == 1240_00 and round_to(-1235_00, 10) == -1240_00
