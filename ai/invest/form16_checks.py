"""The sums a Form 16 must add up to, line by line. One that fails puts the import in review."""

from __future__ import annotations

from ai.invest.form16_schema import EXEMPT_SECTIONS, VIA_SECTIONS

TOLERANCE = 1  # rupee
TAX_ROUNDING = 5  # rupees: line 17 rounded to the nearest ₹10


def run(f: dict) -> list[dict]:
    """`f`: the model's answer (rupees, None when not read). Returns [{name, ok}] for the checks that could run."""
    out: list[dict] = []

    def check(name: str, total: str, parts: list[tuple[str, int]], tolerance: float = TOLERANCE) -> None:
        values = [f.get(k) for k, _ in parts]
        if f.get(total) is None or any(v is None for v in values):
            return
        expected = sum(sign * float(v) for (_, sign), v in zip(parts, values) if v is not None)
        out.append({"name": name, "ok": abs(float(f[total]) - expected) <= tolerance})

    quarters = f.get("part_a_quarters") or []
    for field, label in (("tax_deducted", "tax deducted"), ("amount_paid", "amount paid")):
        values = [q.get(field) for q in quarters]
        total = f.get(f"part_a_total_{field}")
        if quarters and total is not None and None not in values:
            out.append({"name": f"Part A: quarters' {label} add up to the total",
                        "ok": abs(float(total) - sum(float(v) for v in values)) <= TOLERANCE})
    check("1(d) gross salary = 1(a) + 1(b) + 1(c)", "gross_salary",
          [("salary_17_1", 1), ("perquisites_17_2", 1), ("profits_17_3", 1)])
    exempt_items = [(k, 1) for k in EXEMPT_SECTIONS if f.get(k) is not None]
    if exempt_items:
        check("2 total exemption = the section 10 items", "exempt_total", exempt_items)
    check("3 salary from this employer = 1(d) − 2", "total_salary", [("gross_salary", 1), ("exempt_total", -1)])
    check("5 section 16 deductions = 4(a) + 4(b) + 4(c)", "deductions_16_total",
          [("standard_deduction", 1), ("entertainment_allowance", 1), ("professional_tax", 1)])
    check("6 income from salaries = 3 + 1(e) − 5", "income_from_salaries",
          [("total_salary", 1), ("salary_other_employers", 1), ("deductions_16_total", -1)])
    check("8 other income = 7(a) + 7(b)", "other_income_total", [("house_property", 1), ("other_sources", 1)])
    check("9 gross total income = 6 + 8", "gross_total_income", [("income_from_salaries", 1), ("other_income_total", 1)])
    via_items = [(k, 1) for k in VIA_SECTIONS if f.get(k) is not None]
    if via_items:
        check("11 Chapter VI-A total = the items", "via_total", via_items)
    check("12 total income = 9 − 11", "total_income", [("gross_total_income", 1), ("via_total", -1)])
    check("17 tax payable = 13 + 15 + 16 − 14", "tax_payable",
          [("tax_on_total_income", 1), ("surcharge", 1), ("cess", 1), ("rebate_87a", -1)], TAX_ROUNDING)
    check("19 net tax payable = 17 − 18", "net_tax_payable", [("tax_payable", 1), ("relief_89", -1)])
    return out
