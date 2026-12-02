"""`/extract-form16`: text + masking, code facts."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

import ai.invest.form16 as form16
from ai.invest import form16_checks
from ai.invest.form16_schema import schema
from ai.invest.form16_text import mask, read_text, regime, tax_year
from ai.llm import LLMConfig, LLMOutputError, LLMReply
from ai.worker import app
from evals.synthetic.form16_samples import SAMPLES, failing_checks, printed_answer, write
from evals.synthetic.pdf_writer import Page, write_pdf

CFG = LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm")


class FakeChat:
    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls: list[dict] = []

    def __call__(self, cfg, messages, schema, max_tokens=400):
        self.calls.append({"messages": messages, "schema": schema})
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return LLMReply(answer, json.dumps(answer), "fake", 2500, 900, 15000)


@pytest.fixture(scope="module")
def pdfs(tmp_path_factory):
    return write(tmp_path_factory.mktemp("form16"))


@pytest.mark.parametrize("name", list(SAMPLES))
def test_every_sample_reads_into_the_contract(pdfs, name):
    path, truth = pdfs[name]
    f = SAMPLES[name]
    out = form16.extract_form16(str(path), CFG, chat=FakeChat(printed_answer(f)))
    assert {"tax_year", "employer", "part_a", "part_b", "checks", "regime"} <= set(out)
    assert out["tax_year"] == "2025-26" and out["regime"] == f.regime
    assert out["employer"] == "TAN ••••••234E"
    assert out["part_a"]["tds_quarters"][0]["tax_deducted_paise"] == truth["tds_quarters"][0]
    failed = {c["name"] for c in out["checks"] if not c["ok"]}
    assert failed == failing_checks(f)
    assert out["needs_review"] == bool(failed)
    pb = out["part_b"]
    if not f.errors:
        for key in ("gross_salary_paise", "total_salary_paise", "standard_deduction_paise", "professional_tax_paise",
                    "income_from_salaries_paise", "total_income_paise", "tax_on_total_income_paise", "cess_paise",
                        "net_tax_payable_paise"):
            assert pb[key] == truth[key], key
        assert out["part_a"]["tds_total_paise"] == truth["tds_total_paise"]
        assert pb["chapter_via"] == {k: v for k, v in truth["chapter_via"].items() if v or k == "total"}


def test_the_model_sees_masked_text_and_a_strict_schema(pdfs):
    path, _ = pdfs["old_regime"]
    chat = FakeChat(printed_answer(SAMPLES["old_regime"]))
    form16.extract_form16(str(path), CFG, chat=chat)
    prompt = chat.calls[0]["messages"][-1]["content"]
    f = SAMPLES["old_regime"]
    for secret in (f.employee, f.employer, f.employee_pan, f.tan, f.employer_pan, "RAVI", "KULKARNI", "411001"):
        assert secret not in prompt, secret
    for kept in ("17(1)", "10(13A)", "80CCD(1B)", "1500000.00", "Q4", "115BAC(1A)? Yes", "2026-27"):
        assert kept in prompt, kept
    s = chat.calls[0]["schema"]
    assert s["additionalProperties"] is False and set(s["required"]) == set(s["properties"])


def test_code_facts():
    text = "Assessment Year: 2026-27\nWhether opting out of taxation u/s 115BAC(1A)? No"
    assert tax_year(text) == "2025-26" and regime(text) == "new"
    assert regime("opting out of taxation u/s 115BAC(1A) : Yes") == "old" and regime("nothing") == "unknown"
    assert mask("Mr. RAHUL SHARMA, ABCDE1234F, rahul@example.com, 9876543210, Gross Salary 12,40,000.00") == \
        "Mr. NAME, [PAN], [EMAIL], [PHONE], Gross Salary 12,40,000.00"


def test_checks_skip_what_was_not_read_and_allow_288b_rounding():
    f = printed_answer(SAMPLES["old_regime"])
    assert all(c["ok"] for c in form16_checks.run(f))
    f["cess"] = f["cess"] + 3  # 13 + 16 is now ₹4.20 above the printed (rounded) tax payable: within ₹5
    assert all(c["ok"] for c in form16_checks.run(f))
    names = {c["name"] for c in form16_checks.run({"gross_salary": 100, "salary_17_1": 100})}
    assert names == set()  # 1(b), 1(c) not read: the check doesn't run


def test_a_bad_reply_is_retried_then_reported(pdfs):
    path, _ = pdfs["new_regime"]
    chat = FakeChat(LLMOutputError("reply is not valid JSON"), printed_answer(SAMPLES["new_regime"]))
    assert form16.extract_form16(str(path), CFG, chat=chat)["regime"] == "new" and len(chat.calls) == 2
    from ai.errors import WorkerError

    with pytest.raises(WorkerError) as e:
        form16.extract_form16(str(path), CFG, chat=FakeChat(LLMOutputError("x"), LLMOutputError("x")))
    assert e.value.code == "llm_unavailable"


LLM = {"base_url": "http://127.0.0.1:8090/v1", "model": "llm"}


def test_route_and_errors(pdfs, tmp_path, monkeypatch):
    client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)
    monkeypatch.setattr(form16, "chat_json", FakeChat(printed_answer(SAMPLES["new_regime"])))
    r = client.post("/extract-form16", json={"path": str(pdfs["new_regime"][0]), "llm": LLM})
    assert r.status_code == 200 and r.json()["needs_review"] is False

    other = tmp_path / "other.pdf"
    page = Page()
    page.text(40, 40, "Statement of account")
    write_pdf(other, [page])
    r = client.post("/extract-form16", json={"path": str(other), "llm": LLM})
    assert r.status_code == 415 and r.json()["code"] == "unsupported_file"

    from evals.synthetic.form16_writer import write_form16

    locked = tmp_path / "locked.pdf"
    write_form16(locked, SAMPLES["new_regime"])
    pages = read_text(locked)  # sanity: an open copy reads
    assert "FORM NO. 16" in pages
    from evals.synthetic import pdf_writer

    p = Page()
    p.text(40, 40, "FORM NO. 16")
    pdf_writer.write_pdf(locked, [p], password="AAAPV1234C")
    r = client.post("/extract-form16", json={"path": str(locked), "llm": LLM})
    assert r.status_code == 422 and r.json()["code"] == "password_protected"


def test_schema_has_a_field_per_line():
    props = schema()["properties"]
    assert len(props) >= 45 and "via_80ccd_1b" in props and "net_tax_payable" in props
