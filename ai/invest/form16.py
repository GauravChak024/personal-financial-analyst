"""POST /extract-form16: code reads the year and the regime, the model copies the printed figures, code checks the sums."""

from __future__ import annotations

import time
from collections.abc import Callable

from ai.errors import WorkerError
from ai.extract.filetype import FileType
from ai.invest import form16_checks, form16_schema, form16_text
from ai.invest.files import checked_path
from ai.invest.form16_schema import EXEMPT_SECTIONS, VIA_SECTIONS
from ai.invest.money import paise
from ai.llm import LLMConfig, LLMOutputError, LLMReply, chat_json

ATTEMPTS = 2
MAX_TOKENS = 1500


def extract_form16(path_str: str, llm: LLMConfig, chat: Callable[..., LLMReply] | None = None) -> dict:
    t0 = time.perf_counter()
    path, _ = checked_path(path_str, {FileType.PDF}, "PDF (Form 16 is a PDF from TRACES or your employer)")
    text = form16_text.read_text(path)
    if "form no. 16" not in text.lower() and "form 16" not in text.lower():
        raise WorkerError("unsupported_file", "this PDF doesn't look like a Form 16")
    answer, replies = read_fields(form16_text.mask(text), llm, chat or chat_json)
    checks = form16_checks.run(answer)
    regime = form16_text.regime(text)
    out = to_contract(answer, regime, form16_text.tax_year(text) or _tax_year(answer.get("assessment_year")),
                      form16_text.employer_label(text), checks)
    out["llm"] = {"model": replies[-1].model, "prompt_tokens": sum(r.prompt_tokens or 0 for r in replies),
                  "completion_tokens": sum(r.completion_tokens or 0 for r in replies), "ms": sum(r.ms for r in replies)}
    out["ms"] = round((time.perf_counter() - t0) * 1000)
    return out


def read_fields(masked: str, llm: LLMConfig, chat: Callable[..., LLMReply]) -> tuple[dict, list[LLMReply]]:
    msgs, schema = form16_schema.messages(masked), form16_schema.schema()
    replies: list[LLMReply] = []
    error = "no answer"
    for _ in range(ATTEMPTS):
        try:
            reply = chat(llm, msgs, schema, max_tokens=MAX_TOKENS)
        except LLMOutputError as e:
            error = str(e)
            continue
        replies.append(reply)
        return reply.content, replies
    raise WorkerError("llm_unavailable", f"the model did not return the Form 16 fields ({error})")


def to_contract(f: dict, regime: str, tax_year: str | None, employer: str | None, checks: list[dict]) -> dict:
    p = lambda key: paise(f.get(key))  # noqa: E731 — rupees as printed → paise (None stays None)
    quarters = [{"quarter": q.get("quarter"), "amount_paid_paise": paise(q.get("amount_paid")),
                 "tax_deducted_paise": paise(q.get("tax_deducted")),
                 "tax_deposited_paise": paise(q.get("tax_deposited"))} for q in f.get("part_a_quarters") or []]
    exempt = {sec: p(k) for k, sec in EXEMPT_SECTIONS.items() if f.get(k)}
    via = {sec: p(k) for k, sec in VIA_SECTIONS.items() if f.get(k)}
    return {
        "tax_year": tax_year,
        "employer": employer,
        "regime": regime,
        "part_a": {"tds_quarters": quarters, "tds_total_paise": p("part_a_total_tax_deducted"),
                   "tds_deposited_total_paise": p("part_a_total_tax_deposited"),
                   "amount_paid_total_paise": p("part_a_total_amount_paid")},
        "part_b": {
            "salary_17_1_paise": p("salary_17_1"), "perquisites_17_2_paise": p("perquisites_17_2"),
            "profits_17_3_paise": p("profits_17_3"), "gross_salary_paise": p("gross_salary"),
            "salary_other_employers_paise": p("salary_other_employers"),
            "exempt_allowances": {**exempt, "total": p("exempt_total")},
            "total_salary_paise": p("total_salary"), "standard_deduction_paise": p("standard_deduction"),
            "entertainment_allowance_paise": p("entertainment_allowance"),
            "professional_tax_paise": p("professional_tax"), "deductions_16_paise": p("deductions_16_total"),
            "income_from_salaries_paise": p("income_from_salaries"),
            "other_income": {"house_property": p("house_property"), "other_sources": p("other_sources"),
                             "total": p("other_income_total")},
            "gross_total_income_paise": p("gross_total_income"),
            "chapter_via": {**via, "total": p("via_total")},
            "total_income_paise": p("total_income"), "tax_on_total_income_paise": p("tax_on_total_income"),
            "rebate_87a_paise": p("rebate_87a"), "surcharge_paise": p("surcharge"), "cess_paise": p("cess"),
            "tax_payable_paise": p("tax_payable"), "relief_89_paise": p("relief_89"),
            "net_tax_payable_paise": p("net_tax_payable"),
        },
        "checks": checks,
        "needs_review": not checks or not all(c["ok"] for c in checks) or regime == "unknown",
    }


def _tax_year(assessment_year: str | None) -> str | None:
    if not assessment_year or len(assessment_year) < 4 or not assessment_year[:4].isdigit():
        return None
    start = int(assessment_year[:4]) - 1
    return f"{start}-{str(start + 1)[2:]}"
