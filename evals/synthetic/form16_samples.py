"""The made-up Form 16s: both regimes, and some with planted mistakes."""

from __future__ import annotations

from pathlib import Path

from evals.synthetic.form16_writer import Form16, planted, write_form16

L = 100_000_00  # one lakh rupees, in paise

SAMPLES: dict[str, Form16] = {
    # the synthetic tax year's employer (tax_year.py): new regime, ₹24 lakh, TDS = the tax on salary
    "new_regime": Form16(regime="new", salary_17_1=23 * L, perquisites_17_2=1 * L, professional_tax=2_400_00),
    "old_regime": Form16(regime="old", salary_17_1=15 * L, perquisites_17_2=20_000_00, exempt={"10(13A)": 1_20_000_00},
                         professional_tax=2_400_00, chapter_via={"80C": 1_50_000_00, "80D": 25_000_00}),
    "old_regime_nps": Form16(regime="old", salary_17_1=9 * L, exempt={"10(13A)": 60_000_00, "10(5)": 25_000_00},
                             professional_tax=2_400_00,
                             chapter_via={"80C": 1_20_000_00, "80CCD(1B)": 50_000_00, "80D": 18_500_00}),
    "new_bad_part_a": Form16(regime="new", salary_17_1=18 * L, errors=("part_a_total",)),
    "old_bad_totals": Form16(regime="old", salary_17_1=12 * L, chapter_via={"80C": 1_50_000_00},
                             professional_tax=2_400_00, errors=("gross_total", "via_total")),
}
FAILING_CHECKS = {  # planted error → the checks that must fail
    "part_a_total": ["Part A: quarters' tax deducted add up to the total"],
    "gross_total": ["1(d) gross salary = 1(a) + 1(b) + 1(c)", "3 salary from this employer = 1(d) − 2"],
    "via_total": ["11 Chapter VI-A total = the items", "12 total income = 9 − 11"],
}
VIA_FIELDS = {"80C": "via_80c", "80CCC": "via_80ccc", "80CCD(1)": "via_80ccd_1", "80CCD(1B)": "via_80ccd_1b",
              "80CCD(2)": "via_80ccd_2", "80D": "via_80d", "80E": "via_80e", "80G": "via_80g", "80TTA": "via_80tta"}
EXEMPT_FIELDS = {"10(5)": "exempt_10_5", "10(10)": "exempt_10_10", "10(10AA)": "exempt_10_10aa",
                 "10(13A)": "exempt_10_13a"}


def write(out_dir: Path) -> dict[str, tuple[Path, dict]]:
    """Every sample as a PDF in out_dir: {name: (path, true fields)}."""
    out_dir.mkdir(parents=True, exist_ok=True)
    return {name: (out_dir / f"form16_{name}.pdf", write_form16(out_dir / f"form16_{name}.pdf", f))
            for name, f in SAMPLES.items()}


def printed_answer(f: Form16) -> dict:
    """The reader's schema filled with what the PDF prints (rupees), planted errors included."""
    v = f.fields()
    r = lambda paise: paise / 100  # noqa: E731
    gross = v["gross_salary_paise"] + planted(f, "gross_total")
    via_total = v["chapter_via"]["total"] + planted(f, "via_total")
    tds_total = v["tds_total_paise"] + planted(f, "part_a_total")
    ay = int(f.tax_year[:4]) + 1
    paid = [v["gross_salary_paise"] // 4] * 3
    paid.append(v["gross_salary_paise"] - sum(paid))
    answer: dict = {
        "assessment_year": f"{ay}-{str(ay + 1)[2:]}",
        "part_a_quarters": [{"quarter": f"Q{i + 1}", "amount_paid": r(a), "tax_deducted": r(t), "tax_deposited": r(t)}
                            for i, (a, t) in enumerate(zip(paid, v["tds_quarters"]))],
        "part_a_total_amount_paid": r(sum(paid)), "part_a_total_tax_deducted": r(tds_total),
        "part_a_total_tax_deposited": r(tds_total),
        "salary_17_1": r(v["salary_17_1_paise"]), "perquisites_17_2": r(v["perquisites_17_2_paise"]),
        "profits_17_3": r(v["profits_17_3_paise"]), "gross_salary": r(gross), "salary_other_employers": 0.0,
        "exempt_10_10a": None, "exempt_other": None, "exempt_total": r(v["exempt_allowances"]["total"]),
        "total_salary": r(v["total_salary_paise"]), "standard_deduction": r(v["standard_deduction_paise"]),
        "entertainment_allowance": 0.0, "professional_tax": r(v["professional_tax_paise"]),
        "deductions_16_total": r(v["deductions_16_paise"]), "income_from_salaries": r(v["income_from_salaries_paise"]),
        "house_property": 0.0, "other_sources": 0.0, "other_income_total": 0.0,
        "gross_total_income": r(v["gross_total_income_paise"]),
        "via_80ccg": None, "via_80cch": None, "via_80ttb": None, "via_other": None, "via_total": r(via_total),
        "total_income": r(v["total_income_paise"]), "tax_on_total_income": r(v["tax_on_total_income_paise"]),
        "rebate_87a": r(v["rebate_87a_paise"]), "surcharge": 0.0, "cess": r(v["cess_paise"]),
        "tax_payable": r(v["tax_payable_paise"]), "relief_89": 0.0, "net_tax_payable": r(v["net_tax_payable_paise"]),
    }
    for sec, key in EXEMPT_FIELDS.items():
        answer[key] = r(v["exempt_allowances"].get(sec, 0))
    for sec, key in VIA_FIELDS.items():
        answer[key] = r(v["chapter_via"].get(sec, 0))
    return answer


def failing_checks(f: Form16) -> set[str]:
    return {name for e in f.errors for name in FAILING_CHECKS[e]}
