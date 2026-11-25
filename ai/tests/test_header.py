"""Header guess + fingerprint with golden values for the four synthetic layouts."""

import hashlib

import pytest

from ai.extract.extractor import extract_file
from ai.extract.cells import Row
from ai.extract.header import fingerprint, guess_header

GOLDEN = {  # file → (header_guess, header row, fingerprint)
    "hdfc_savings_2025-04_2025-10.csv": (4, ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.",
                                             "Deposit Amt.", "Closing Balance"],
                                         "c932f15d62f9610efbf5c10eb6368e2a9310a1be181e3fb405cf481ff9aeec17"),
    "sbi_savings_fy2025-26.xlsx": (4, ["Txn Date", "Value Date", "Description", "Ref No./Cheque No.", "Debit",
                                       "Credit", "Balance"],
                                   "2cd9f0b2755e7d1a5f0c3b110938228502b4b4d6d68fa22582811f194104c0e4"),
    "canara_savings_fy2025-26.csv": (0, ["Transaction Date", "Value Date", "Cheque No.", "Description",
                                         "Branch Code", "Debit", "Credit", "Balance"],
                                     "cd1b409e98e985e299c7e6e4c3d30f5f45184922434f6542115234fcbef35c1a"),
    "hdfc_cc_fy2025-26.csv": (1, ["Date", "Transaction Details", "Amount (in Rs.)"],
                              "336f006f555ff19d1ae092d38da964c0b061501554917cfadf608f8808f9e406"),
}


@pytest.mark.parametrize("name", list(GOLDEN))
def test_golden_header_and_fingerprint(statements, name):
    guess, header, fp = GOLDEN[name]
    sheet = extract_file(str(statements / name))["sheets"][0]
    assert sheet["header_guess"] == guess
    assert sheet["rows"][guess] == header
    assert sheet["fingerprint"] == fp
    # the rule itself: sha256(lower(trim(cells)) joined by "|" + "#" + column count)
    key = "|".join(c.lower() for c in header) + f"#{len(header)}"
    assert fp == hashlib.sha256(key.encode()).hexdigest()


def test_same_layout_same_fingerprint(statements):
    a = extract_file(str(statements / "hdfc_savings_2025-04_2025-10.csv"))["sheets"][0]["fingerprint"]
    b = extract_file(str(statements / "hdfc_savings_2025-10_2026-03.csv"))["sheets"][0]["fingerprint"]
    assert a == b


def test_fingerprint_ignores_case_and_padding_but_not_columns():
    assert fingerprint(["Date", "Narration", "Amount"]) == fingerprint(["date", " NARRATION ", "amount"])
    assert fingerprint(["Date", "Narration", "Amount"]) != fingerprint(["Date", "Narration", "Amount", "Balance"])


def test_guess_needs_three_text_cells_and_a_date_below():
    rows = [["Name", "X"],
            ["Date", "Details", "Amount"],
            [],  # a blank line under the header doesn't hide the date row
            ["01/04/2025", "SHOP", "10.00"]]
    assert guess_header(rows) == 1
    assert guess_header([["Date", "Details", "Amount"], ["Total", "x", "y"]]) is None
    # an "Opening Balance" line between the header and the first transaction (real Canara e-passbook)
    assert guess_header([["Date", "Particulars", "Deposits", "Withdrawals", "Balance"], ["Opening Balance", "13,508.27"],
                         ["01/09/2026", "UPI/DR/1/X", "", "10.00", "13,498.27"]]) == 0
    # an account-details line just above the real header is not taken for it (real HDFC statement)
    assert guess_header([["Nomination:", "NotRegistered", "AccountType", ": SAVINGS"], ["01/09/2026"],
                         ["Date", "Narration", "Chq./Ref.No.", "WithdrawalAmt.", "DepositAmt.", "ClosingBalance"],
                         ["01/09/26", "UPI-X", "1", "10.00", "", "90.00"]]) == 2
    # ...but not when the date is more than 8 non-empty rows away
    far: list[Row] = [["Date", "Details", "Amount"], *[[c] for c in "abcdefgh"], ["01/04/2025", "x", "1.00"]]
    assert guess_header(far) is None
    # a data row is mostly numeric, so it is never taken for the header
    assert guess_header([["01/04/2025", "SHOP", "10.00", "20.00"], ["02/04/2025", "SHOP", "1.00", "19.00"]]) is None


def test_no_header_found_falls_back_to_row_one_with_a_warning(tmp_path):
    f = tmp_path / "x.csv"
    f.write_text("a,b\n1,2\n", encoding="utf-8")
    r = extract_file(str(f))
    assert r["sheets"][0]["header_guess"] == 0
    assert any("no header row" in w for w in r["warnings"])
