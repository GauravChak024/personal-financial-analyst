"""Writes a made-up Form 16 as a PDF in the prescribed layout.

`errors` plants a wrong total (TDS, gross salary or deductions), to test that the reader's checks notice.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from evals.synthetic.pdf_writer import Page, write_pdf
from evals.tax.reference import Case, compute, load_pack

X_LABEL, X_SUB, R_AMOUNT = 40, 60, 540
LINE = 13
PLANTED = {"part_a_total": 1000_00, "gross_total": 50000_00, "via_total": 10000_00}  # paise added to the printed total


def planted(f: "Form16", error: str) -> int:
    return PLANTED[error] if error in f.errors else 0


@dataclass
class Form16:
    regime: str  # "new" | "old" (old = the employee opted out of 115BAC(1A))
    salary_17_1: int  # paise
    perquisites_17_2: int = 0
    profits_17_3: int = 0
    exempt: dict[str, int] = field(default_factory=dict)  # "10(13A)" HRA, "10(5)" LTA, …
    professional_tax: int = 0  # paid; deducted only where the regime allows it
    chapter_via: dict[str, int] = field(default_factory=dict)  # deductible amounts the employer allowed (old regime)
    tds_quarters: tuple[int, int, int, int] | None = None  # None: spread the tax over the quarters
    tax_year: str = "2025-26"
    employer: str = "Northwind Analytics Private Limited"
    employer_address: str = "Plot 7, Sample Tech Park, Pune 411057"
    employee: str = "ASHA VERMA"
    employee_address: str = "12 Sample Nagar, Pune 411001"
    employer_pan: str = "AABCN1234F"
    tan: str = "PNEN01234E"
    employee_pan: str = "AAAPV1234C"
    errors: tuple[str, ...] = ()

    # ── derived (the true values) ──
    @property
    def gross(self) -> int:
        return self.salary_17_1 + self.perquisites_17_2 + self.profits_17_3

    def fields(self) -> dict:
        """The true value of every field the reader should return (paise), keyed like the reader's output."""
        pack = load_pack(self.tax_year)
        reg = pack["regimes"][self.regime]
        exempt_total = sum(self.exempt.values()) if reg.get("exempt_allowances_allowed") else 0
        exempt = dict(self.exempt) if reg.get("exempt_allowances_allowed") else {}
        total_salary = self.gross - exempt_total
        pt = self.professional_tax if reg.get("professional_tax_allowed") else 0
        r = compute(pack, Case(regime=self.regime, salary_gross=self.gross, exempt_allowances=exempt_total,
                               professional_tax=pt, deductions={k: v for k, v in self.chapter_via.items()}))
        std = r["standard_deduction"]
        via = {k: v for k, v in self.chapter_via.items()} if self.regime == "old" else {}
        via_total = r["deductions"]
        tax_on_total = r["slab_tax"]
        cess = r["cess"]
        payable = r["total_tax"]
        quarters = self.tds_quarters or _spread(payable)
        return {
            "salary_17_1_paise": self.salary_17_1, "perquisites_17_2_paise": self.perquisites_17_2,
            "profits_17_3_paise": self.profits_17_3, "gross_salary_paise": self.gross,
            "exempt_allowances": {**exempt, "total": exempt_total}, "total_salary_paise": total_salary,
            "standard_deduction_paise": std, "entertainment_allowance_paise": 0, "professional_tax_paise": pt,
            "deductions_16_paise": std + pt, "income_from_salaries_paise": total_salary - std - pt,
            "gross_total_income_paise": total_salary - std - pt,
            "chapter_via": {**via, "total": via_total}, "total_income_paise": r["total_income"],
            "tax_on_total_income_paise": tax_on_total, "rebate_87a_paise": r["rebate"], "surcharge_paise": 0,
            "cess_paise": cess, "tax_payable_paise": payable, "relief_89_paise": 0, "net_tax_payable_paise": payable,
            "tds_quarters": list(quarters), "tds_total_paise": sum(quarters), "regime": self.regime,
            "tax_year": self.tax_year,
        }


def _spread(total: int) -> tuple[int, int, int, int]:
    """TDS over four quarters: equal parts in whole rupees, the remainder in Q4."""
    part = (total // 4) // 100 * 100
    return part, part, part, total - 3 * part


def money(paise: int) -> str:
    return f"{paise / 100:.2f}"


class _Doc:
    def __init__(self):
        self.pages: list[Page] = []
        self.new_page()

    def new_page(self) -> None:
        self.page = Page(width=595, height=842)
        self.pages.append(self.page)
        self.y = 40.0

    def text(self, x: float, s: str, size: float = 8) -> None:
        self.page.text(x, self.y, s, size)
        self.y += LINE

    def row(self, label: str, amount: int | None, x: float = X_LABEL) -> None:
        if self.y > 800:
            self.new_page()
        self.page.text(x, self.y, label)
        if amount is not None:
            self.page.text(R_AMOUNT, self.y, money(amount), right=True)
        self.y += LINE


def write_form16(path: Path, f: Form16) -> dict:
    """Writes the PDF; returns the true fields (planted errors change only what is printed)."""
    v = f.fields()
    ay_start = int(f.tax_year[:4]) + 1
    printed_quarters = list(v["tds_quarters"])
    printed_total = v["tds_total_paise"] + planted(f, "part_a_total")
    printed_gross = v["gross_salary_paise"] + planted(f, "gross_total")
    printed_via = v["chapter_via"]["total"] + planted(f, "via_total")
    d = _Doc()
    d.text(250, "FORM NO. 16", 11)
    d.text(40, "[See rule 31(1)(a)]")
    d.text(270, "PART A", 10)
    d.text(40, "Certificate under section 203 of the Income-tax Act, 1961 for tax deducted at source on salary paid to an employee")
    d.text(40, "Name and address of the Employer/Specified Bank")
    d.text(40, f"{f.employer}, {f.employer_address}")
    d.text(40, "Name and address of the Employee/Specified senior citizen")
    d.text(40, f"{f.employee}, {f.employee_address}")
    d.text(40, f"PAN of the Deductor: {f.employer_pan}    TAN of the Deductor: {f.tan}    PAN of the Employee: {f.employee_pan}")
    d.text(40, f"Assessment Year: {ay_start}-{str(ay_start + 1)[2:]}    Period with the Employer: From 01-Apr-{ay_start - 1} To 31-Mar-{ay_start}")
    d.y += 6
    d.text(40, "Summary of amount paid/credited and tax deducted at source thereon in respect of the employee")
    heads = ["Quarter(s)", "Receipt Numbers", "Amount paid/credited", "Tax deducted (Rs.)", "Tax deposited (Rs.)"]
    for x, h in zip((40, 110, 250, 370, 470), heads):
        d.page.text(x, d.y, h)
    d.y += LINE
    paid = [v["gross_salary_paise"] // 4] * 3
    paid.append(v["gross_salary_paise"] - sum(paid))
    for q, (amt, tds) in enumerate(zip(paid, printed_quarters), 1):
        d.page.text(40, d.y, f"Q{q}")
        d.page.text(110, d.y, f"QVRXA{q}{q}2{q}")
        d.page.text(340, d.y, money(amt), right=True)
        d.page.text(460, d.y, money(tds), right=True)
        d.page.text(560, d.y, money(tds), right=True)
        d.y += LINE
    d.page.text(40, d.y, "Total (Rs.)")
    d.page.text(340, d.y, money(sum(paid)), right=True)
    d.page.text(460, d.y, money(printed_total), right=True)
    d.page.text(560, d.y, money(printed_total), right=True)
    d.y += 2 * LINE

    d.text(240, "PART B (Annexure)", 10)
    d.text(40, "Details of Salary Paid and any other income and tax deducted")
    d.text(40, f"Whether opting out of taxation u/s 115BAC(1A)? {'Yes' if f.regime == 'old' else 'No'}")
    d.row("1. Gross Salary", None)
    d.row("(a) Salary as per provisions contained in section 17(1)", v["salary_17_1_paise"], X_SUB)
    d.row("(b) Value of perquisites under section 17(2)", v["perquisites_17_2_paise"], X_SUB)
    d.row("(c) Profits in lieu of salary under section 17(3)", v["profits_17_3_paise"], X_SUB)
    d.row("(d) Total", printed_gross, X_SUB)
    d.row("(e) Reported total amount of salary received from other employer(s)", 0, X_SUB)
    d.row("2. Less: Allowances to the extent exempt under section 10", None)
    labels = {"10(5)": "(a) Travel concession or assistance under section 10(5)",
              "10(10)": "(b) Death-cum-retirement gratuity under section 10(10)",
              "10(10AA)": "(c) Cash equivalent of leave salary encashment under section 10(10AA)",
              "10(13A)": "(d) House rent allowance under section 10(13A)"}
    for key, label in labels.items():
        d.row(label, v["exempt_allowances"].get(key, 0), X_SUB)
    d.row("(e) Total amount of exemption claimed under section 10", v["exempt_allowances"]["total"], X_SUB)
    d.row("3. Total amount of salary received from current employer [1(d)-2(e)]", v["total_salary_paise"])
    d.row("4. Less: Deductions under section 16", None)
    d.row("(a) Standard deduction under section 16(ia)", v["standard_deduction_paise"], X_SUB)
    d.row("(b) Entertainment allowance under section 16(ii)", 0, X_SUB)
    d.row("(c) Tax on employment under section 16(iii)", v["professional_tax_paise"], X_SUB)
    d.row("5. Total amount of deductions under section 16 [4(a)+4(b)+4(c)]", v["deductions_16_paise"])
    d.row('6. Income chargeable under the head "Salaries" [(3+1(e)-5]', v["income_from_salaries_paise"])
    d.row("7. Add: Any other income reported by the employee under as per section 192(2B)", None)
    d.row("(a) Income (or admissible loss) from house property reported by employee", 0, X_SUB)
    d.row("(b) Income under the head Other Sources offered for TDS", 0, X_SUB)
    d.row("8. Total amount of other income reported by the employee [7(a)+7(b)]", 0)
    d.row("9. Gross total income (6+8)", v["gross_total_income_paise"])
    d.row("10. Deductions under Chapter VI-A", None)
    via_labels = {"80C": "(a) Deduction in respect of life insurance premia, contributions to provident fund etc. under section 80C",
                  "80CCC": "(b) Deduction in respect of contribution to certain pension funds under section 80CCC",
                  "80CCD(1)": "(c) Deduction in respect of contribution by taxpayer to pension scheme under section 80CCD(1)",
                  "80CCD(1B)": "(e) Deductions in respect of amount paid/deposited to notified pension scheme under section 80CCD(1B)",
                  "80CCD(2)": "(f) Deduction in respect of contribution by Employer to pension scheme under section 80CCD(2)",
                  "80D": "(g) Deduction in respect of health insurance premia under section 80D",
                  "80E": "(h) Deduction in respect of interest on loan taken for higher education under section 80E",
                  "80G": "(j) Total Deduction in respect of donations to certain funds, charitable institutions, etc. under section 80G",
                  "80TTA": "(k) Deduction in respect of interest on deposits in savings account under section 80TTA"}
    for key, label in via_labels.items():
        d.row(label, v["chapter_via"].get(key, 0), X_SUB)
    d.row("11. Aggregate of deductible amount under Chapter VI-A", printed_via)
    d.row("12. Total taxable income (9-11)", v["total_income_paise"])
    d.row("13. Tax on total income", v["tax_on_total_income_paise"])
    d.row("14. Rebate under section 87A, if applicable", v["rebate_87a_paise"])
    d.row("15. Surcharge, wherever applicable", v["surcharge_paise"])
    d.row("16. Health and education cess", v["cess_paise"])
    d.row("17. Tax payable (13+15+16-14)", v["tax_payable_paise"])
    d.row("18. Less: Relief under section 89 (attach details)", v["relief_89_paise"])
    d.row("19. Net tax payable (17-18)", v["net_tax_payable_paise"])
    d.y += LINE
    d.text(40, "Verification")
    d.text(40, f"I, RAVI KULKARNI, son/daughter of SURESH KULKARNI working in the capacity of HR MANAGER (designation) do hereby")
    d.text(40, "certify that the information given above is true, complete and correct and is based on the books of account,")
    d.text(40, "documents, TDS statements, and other available records.")
    d.text(40, "Place: PUNE    Date: 15-06-2026    Signature of person responsible for deduction of tax")
    write_pdf(path, d.pages)
    return v
