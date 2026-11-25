"""Layout inference with the LLM mocked."""

import json

import pytest

from ai.errors import WorkerError
from ai.extract.extractor import extract_file
from ai.layout import detect, prompt
from ai.layout.infer import infer
from ai.llm import LLMConfig, LLMOutputError, LLMReply

CFG = LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm")

HDFC_ANSWER = {"date_column": "Date", "narration_column": "Narration", "amount_style": "debit_credit_columns",
               "debit_column": "Withdrawal Amt.", "credit_column": "Deposit Amt.", "amount_column": None,
               "balance_column": "Closing Balance"}


class FakeLLM:
    """Replies with the given answers in turn; records every request."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls: list[dict] = []

    def __call__(self, cfg, messages, schema):
        self.calls.append({"messages": messages, "schema": schema})
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return LLMReply(a, json.dumps(a), "fake", 100, 20, 5)


def _sample(statements, name):
    sheet = extract_file(str(statements / name))["sheets"][0]
    return sheet["rows"][:30], sheet["header_guess"]


def test_profile_combines_code_facts_and_model_mapping(statements):
    rows, h = _sample(statements, "hdfc_savings_2025-04_2025-10.csv")
    llm = FakeLLM(HDFC_ANSWER)
    res = infer(rows, h, CFG, chat=llm).response()
    assert res["profile"] == {"version": 1, "header_line": 5, "date_column": "Date", "date_format": "%d/%m/%y",
                              "narration_column": "Narration", "amount_style": "debit_credit_columns",
                              "debit_column": "Withdrawal Amt.", "credit_column": "Deposit Amt.",
                              "amount_column": None, "balance_column": "Closing Balance", "number_format": "plain",
                              "multiline_narration": False}
    assert res["llm"] == {"model": "fake", "prompt_tokens": 100, "completion_tokens": 20, "ms": 5}


def test_model_sees_only_the_masked_sample(statements):
    rows, h = _sample(statements, "hdfc_savings_2025-04_2025-10.csv")
    llm = FakeLLM(HDFC_ANSWER)
    res = infer(rows, h, CFG, chat=llm).response()
    sent = json.dumps(llm.calls[0]["messages"])
    for secret in ("ARJUN", "MEHTA", "4821", "500007005327", "RAMESH", "rameshk"):
        assert secret not in sent
    assert "ARJUN" not in json.dumps(res["masked_sample"])
    assert res["masked_sample"][h] == rows[h]  # header row unmasked
    assert "untrusted" in llm.calls[0]["messages"][0]["content"]


def test_schema_limits_columns_to_the_header(statements):
    rows, h = _sample(statements, "canara_savings_fy2025-26.csv")
    s = prompt.schema(detect.analyse(rows, h))["properties"]
    assert s["date_column"]["enum"] == ["Transaction Date", "Value Date"]
    assert s["narration_column"]["enum"] == ["Description"]
    assert s["amount_style"]["enum"] == ["debit_credit_columns"]  # decided by code
    assert s["balance_column"]["enum"] == ["Cheque No.", "Branch Code", "Debit", "Credit", "Balance", None]


def test_multiline_and_date_format_from_code(statements):
    rows, h = _sample(statements, "sbi_savings_fy2025-26.xlsx")
    answer = {**HDFC_ANSWER, "date_column": "Txn Date", "narration_column": "Description", "debit_column": "Debit",
              "credit_column": "Credit", "balance_column": "Balance"}
    p = infer(rows, h, CFG, chat=FakeLLM(answer)).profile
    assert p.date_format == "%d %b %Y" and p.multiline_narration is True and p.header_line == 5


def test_invalid_mapping_is_retried_with_the_error(statements):
    rows, h = _sample(statements, "hdfc_cc_fy2025-26.csv")
    bad = {"date_column": "Date", "narration_column": "Transaction Details", "amount_style":
           "amount_with_dr_cr_suffix", "debit_column": None, "credit_column": None, "amount_column": None,
           "balance_column": None}
    good = {**bad, "amount_column": "Amount (in Rs.)"}
    llm = FakeLLM(bad, good)
    inf = infer(rows, h, CFG, chat=llm)
    assert inf.profile.amount_column == "Amount (in Rs.)" and len(inf.replies) == 2
    assert "needs amount_column" in llm.calls[1]["messages"][-1]["content"]
    assert inf.response()["llm"]["prompt_tokens"] == 200


def test_gives_up_after_two_bad_answers(statements):
    rows, h = _sample(statements, "hdfc_cc_fy2025-26.csv")
    with pytest.raises(WorkerError) as e:
        infer(rows, h, CFG, chat=FakeLLM(LLMOutputError("reply is not valid JSON"), LLMOutputError("again")))
    assert e.value.code == "invalid_profile"


def test_balance_check_fixes_swapped_debit_and_credit(statements):
    rows, h = _sample(statements, "hdfc_savings_2025-04_2025-10.csv")
    swapped = {**HDFC_ANSWER, "debit_column": "Deposit Amt.", "credit_column": "Withdrawal Amt."}
    inf = infer(rows, h, CFG, chat=FakeLLM(swapped))
    assert inf.profile.debit_column == "Withdrawal Amt." and inf.profile.credit_column == "Deposit Amt."
    assert inf.first_answer == swapped and "corrected" in inf.notes[0]


def test_balance_check_fixes_wrong_balance_column(statements):
    rows, h = _sample(statements, "canara_savings_fy2025-26.csv")
    answer = {"date_column": "Transaction Date", "narration_column": "Description", "amount_style":
              "debit_credit_columns", "debit_column": "Debit", "credit_column": "Credit", "amount_column": None,
              "balance_column": "Branch Code"}
    assert infer(rows, h, CFG, chat=FakeLLM(answer)).profile.balance_column == "Balance"


def test_bad_header_guess_and_no_transactions():
    with pytest.raises(WorkerError) as e:
        infer([["a"]], 5, CFG, chat=FakeLLM())
    assert e.value.code == "bad_request"
    with pytest.raises(WorkerError) as e:
        infer([["Date", "Details", "Amount"], ["no", "dates", "here"]], 0, CFG, chat=FakeLLM())
    assert e.value.code == "invalid_profile"


def test_month_name_dates_with_dashes_are_supported():
    rows = [["Date", "Details", "Debit", "Credit", "Balance"], ["01-Apr-2025", "A", "10.00", None, "90.00"],
            ["02-Apr-2025", "B", None, "20.00", "110.00"], ["03-Apr-2025", "C", "5.00", None, "105.00"]]
    answer = {"date_column": "Date", "narration_column": "Details", "amount_style": "debit_credit_columns",
              "debit_column": "Debit", "credit_column": "Credit", "amount_column": None, "balance_column": "Balance"}
    assert infer(rows, 0, CFG, chat=FakeLLM(answer, answer)).profile.date_format == "%d-%b-%Y"


def test_unsupported_date_format_is_invalid_profile():
    rows = [["Date", "Details", "Debit", "Credit", "Balance"], ["1 April 2025", "A", "10.00", None, "90.00"],
            ["2 April 2025", "B", None, "20.00", "110.00"]]
    answer = {"date_column": "Date", "narration_column": "Details", "amount_style": "debit_credit_columns",
              "debit_column": "Debit", "credit_column": "Credit", "amount_column": None, "balance_column": "Balance"}
    with pytest.raises(WorkerError) as e:
        infer(rows, 0, CFG, chat=FakeLLM(answer, answer))
    assert e.value.code == "invalid_profile" and "supported date formats" in e.value.message


def test_balance_check_decides_when_the_model_answers_do_not_fit():
    """Real HDFC/Canara statements: the model left debit/credit empty twice; the arithmetic still finds the layout,
    including a Deposits column that happens to be empty in the 30-row sample."""
    from ai.layout.infer import infer
    from ai.llm import LLMReply
    rows = [["Date", "Particulars", "Deposits", "Withdrawals", "Balance"],
            ["Opening Balance", "1,000.00"],
            ["01-09-2026", "UPI/DR/1/SHOP", None, "100.00", "900.00"],
            ["02-09-2026", "UPI/DR/2/CAFE", None, "50.00", "850.00"],
            ["03-09-2026", "UPI/DR/3/FUEL", None, "200.00", "650.00"],
            ["04-09-2026", "UPI/DR/4/BOOKS", None, "150.00", "500.00"]]
    bad = {"date_column": "Date", "narration_column": "Particulars", "amount_style": "debit_credit_columns",
           "debit_column": None, "credit_column": None, "amount_column": "Withdrawals", "balance_column": "Balance"}
    reply = LLMReply(content=bad, raw=json.dumps(bad), model="fake", prompt_tokens=1, completion_tokens=1, ms=1)
    out = infer(rows, 0, LLMConfig(base_url="http://x", model="m"), chat=lambda *a, **k: reply)
    p = out.profile
    assert (p.amount_style, p.debit_column, p.credit_column, p.balance_column) == \
        ("debit_credit_columns", "Withdrawals", "Deposits", "Balance")
    assert any("balance check" in n for n in out.notes)
    assert out.response()["notes"]


def test_a_rejected_mapping_is_named_to_the_model_and_never_accepted_again(statements):
    rows, h = _sample(statements, "hdfc_savings_2025-04_2025-10.csv")
    wrong = {**HDFC_ANSWER, "debit_column": "Deposit Amt.", "credit_column": "Withdrawal Amt."}
    llm = FakeLLM(wrong, HDFC_ANSWER)
    got = infer(rows, h, CFG, chat=llm, rejected=wrong).profile
    assert got.debit_column == "Withdrawal Amt."
    assert "read this file wrongly" in llm.calls[0]["messages"][-1]["content"]
    with pytest.raises(WorkerError, match="read this file wrongly"):  # the right mapping rejected: nothing else fits
        infer(rows, h, CFG, chat=FakeLLM(HDFC_ANSWER, HDFC_ANSWER), rejected=HDFC_ANSWER)
