"""Legacy .xls and text-PDF extraction, password and scanned-PDF handling."""

import re
from datetime import date, datetime

import pytest

from ai.errors import WorkerError
from ai.extract.extractor import extract_file
from evals.synthetic.pdf_writer import Page, write_pdf
from evals.synthetic.unseen import GOLD
from evals.synthetic.xls_writer import ole2, write_xls


def test_xls_cells_follow_the_contract(tmp_path):
    f = tmp_path / "a.xls"
    write_xls(f, {"Stmt": [["Card", "XXXX 1234"], [], ["Date", "Details", "Amt"],
                           [date(2025, 4, 1), "  CAFÉ \n DAY ", 1386.5],
                           [datetime(2025, 4, 2, 10, 30), "X", 112400.0]],
                  "Blank": []})
    r = extract_file(str(f))
    assert r["kind"] == "xls" and [s["name"] for s in r["sheets"]] == ["Stmt"]
    sheet = r["sheets"][0]
    assert sheet["header_guess"] == 2
    assert sheet["rows"] == [["Card", "XXXX 1234"], [], ["Date", "Details", "Amt"],
                             ["2025-04-01", "CAFÉ DAY", "1386.5"], ["2025-04-02 10:30:00", "X", "112400"]]


def test_xls_card_layout(unseen_files):
    sheet = extract_file(str(unseen_files["u3_card.xls"]))["sheets"][0]
    assert sheet["rows"][4] == ["08-04-2025", "HP PETROL PUMP ANDHERI", "28", "2,800.00 Dr"]


def test_protected_excel_file_asks_for_an_open_copy(tmp_path):
    f = tmp_path / "locked.xlsx"
    f.write_bytes(ole2({"EncryptionInfo": b"\x04\x00\x04\x00", "EncryptedPackage": b"\x00" * 64}))
    with pytest.raises(WorkerError) as e:
        extract_file(str(f))
    assert e.value.code == "password_protected" and "open copy" in e.value.message


def _small_pdf(path, password=None):
    p = Page()
    p.text(40, 40, "Statement for ARJUN MEHTA", 10)
    for x, h in zip([40, 110, 330, 420, 500, 580], ["Date", "Narration", "Ref", "Debit", "Credit", "Balance"]):
        p.text(x, 80, h)
    for y, date_, narration in ((95, "01/04/2025", "UPI/123/SHOP"), (110, "02/04/2025", "SALARY")):
        p.text(40, y, date_)
        p.text(110, y, narration)
    p.text(470, 95, "1,386.00", right=True)  # amounts right-aligned under their headers
    p.text(630, 95, "9,000.00", right=True)
    p.text(550, 110, "12,000.00", right=True)
    p.text(630, 110, "21,000.00", right=True)
    write_pdf(path, [p], password=password)


def test_borderless_pdf_keeps_empty_cells_in_place(tmp_path):
    f = tmp_path / "a.pdf"
    _small_pdf(f)
    r = extract_file(str(f))
    sheet = r["sheets"][0]
    assert r["kind"] == "pdf" and sheet["name"] == "pdf" and sheet["row_pages"] == [1, 1, 1, 1]
    assert sheet["header_guess"] == 1
    assert sheet["rows"][2] == ["01/04/2025", "UPI/123/SHOP", None, "1,386.00", None, "9,000.00"]
    assert sheet["rows"][3] == ["02/04/2025", "SALARY", None, None, "12,000.00", "21,000.00"]


def test_protected_pdf_asks_for_an_open_copy(tmp_path):
    f = tmp_path / "locked.pdf"
    _small_pdf(f, password="s3cret")
    with pytest.raises(WorkerError) as e:
        extract_file(str(f))
    assert e.value.code == "password_protected" and e.value.status == 422 and "open copy" in e.value.message


def test_pdf_without_text_is_scanned(tmp_path):
    f = tmp_path / "scan.pdf"
    p = Page()
    p.line(10, 10, 100, 100)
    write_pdf(f, [p])
    with pytest.raises(WorkerError) as e:
        extract_file(str(f))
    assert e.value.code == "scanned_pdf"


def test_ruled_pdf_over_pages(unseen_files):
    r = extract_file(str(unseen_files["u5_ruled.pdf"]))
    sheet = r["sheets"][0]
    assert "read from ruled tables" in r["warnings"]
    header = ["Tran Date", "Chq No", "Particulars", "Debit", "Credit", "Balance", "Init. Br"]
    assert sheet["rows"][0] == header and sheet["rows"].count(header) == max(sheet["row_pages"])  # one per page
    assert sheet["rows"][2] == ["02-04-2025", None, "UPI-RAMESH KULKARNI-rameshk@okaxis-SBIN0000196-500 007006514-RENT",
                                "25000.00", None, "105850.00", "1234"]  # wrapped inside its cell: one row


def test_borderless_pdf_over_pages(unseen_files):
    sheet = extract_file(str(unseen_files["u6_borderless.pdf"]))["sheets"][0]
    rows, pages = sheet["rows"], sheet["row_pages"]
    assert rows[4] == ["Date", "Narration", "Chq/Ref No", "Withdrawal (Dr)", "Deposit (Cr)", "Balance"]
    # the wrapped narration line is merged into its transaction; it was cut mid-word at the column edge, so no space
    assert rows[5] == ["01/04/2025", "NEFT CR-CITI0000001-ACME TECHNOLOGIES PVT LTD-SALARY APR 2025", "0007005327",
                       None, "1,12,400.00", "1,30,850.00"]
    assert re.fullmatch(r"\d\d/\d\d/\d{4}", rows[6][0] or "")  # the next row is the next transaction
    assert max(pages) >= 2 and pages == sorted(pages)


@pytest.mark.parametrize("name", list(GOLD))
def test_unseen_header_guess_matches_gold(unseen_files, name):
    assert extract_file(str(unseen_files[name]))["sheets"][0]["header_guess"] + 1 == GOLD[name]["header_line"]


def test_pdf_reports_the_amounts_printed_anywhere_in_it():
    from ai.extract.pdf_reader import document_amounts
    assert document_amounts("Total Dues 12,345.67 Payments 15000 Purchases 1149.9 Page 1 of 3") == \
        sorted({1234567, 1500000, 114990, 100, 300})
