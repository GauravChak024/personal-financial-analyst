"""Extraction per file type (CSV, XLSX, HTML-as-XLS) and its error codes. XLS and PDF live in their own test files."""

from datetime import datetime

import pytest
from openpyxl import Workbook

from ai.errors import WorkerError
from ai.extract.extractor import extract_file
from ai.extract.filetype import FileType, sniff


def test_csv_cells_stay_as_written(statements):
    r = extract_file(str(statements / "canara_savings_fy2025-26.csv"))
    assert r["kind"] == "csv" and len(r["file_sha256"]) == 64
    sheet = r["sheets"][0]
    assert sheet["name"] == "csv" and "row_pages" not in sheet
    assert sheet["rows"][1] == ["02-04-2025 14:25:25", "02-04-2025", None,
                                "UPI/500007064352/DR/DMART/HDFC/dmart@icici", "2345", "1,386.00", None, "23,494.00"]
    assert sheet["rows"][-3] == []  # the blank line before the footer is kept, so line numbers stay meaningful
    assert sheet["rows"][-1] == ["This is a computer generated statement."]


def test_card_csv_keeps_dr_cr_suffix(statements):
    rows = extract_file(str(statements / "hdfc_cc_fy2025-26.csv"))["sheets"][0]["rows"]
    assert rows[2] == ["08/04/2025", "HP PETROL PUMP ANDHERI", "2800.00 Dr"]


def test_xlsx_native_numbers_and_text_dates(statements):
    r = extract_file(str(statements / "sbi_savings_fy2025-26.xlsx"))
    assert r["kind"] == "xlsx"
    sheet = r["sheets"][0]
    assert sheet["name"] == "Statement"
    assert sheet["rows"][5] == ["03 Apr 2025", "03 Apr 2025", "NEFT/007021933/ARJUN MEHTA/HDFC0001234/S",
                                "500007021933", None, "30000", "92310.5"]
    assert sheet["rows"][6] == [None, None, "ELF TRANSFER"]  # continuation row: trailing empties dropped


def test_xlsx_native_dates_and_several_sheets(tmp_path):
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Txns"
    ws.append(["Date", "Particulars", "Withdrawals", "Deposits", "Balance"])
    ws.append([datetime(2025, 4, 1), "  SALARY \n APRIL ", None, 112400.0, 130850.5])
    ws.append([datetime(2025, 4, 2, 10, 30), "RENT", 25000, None, 105850.5])
    wb.create_sheet("Empty")
    notes = wb.create_sheet("Notes")
    notes.append(["Generated", "by", "the bank"])
    path = tmp_path / "3f9a.upload"  # the extension is only a hint: the bytes decide
    wb.save(path)
    r = extract_file(str(path))
    assert [s["name"] for s in r["sheets"]] == ["Txns", "Notes"]
    assert any("Empty" in w for w in r["warnings"])
    rows = r["sheets"][0]["rows"]
    assert rows[1] == ["2025-04-01", "SALARY APRIL", None, "112400", "130850.5"]
    assert rows[2] == ["2025-04-02 10:30:00", "RENT", "25000", None, "105850.5"]


def test_semicolon_csv_and_windows_1252(tmp_path):
    f = tmp_path / "s.csv"
    f.write_bytes("Statement for Ren\xe9\nDate;Remarks;Debit;Credit;Balance\n01/04/2025;CAF\xc9;10,00;;90,00\n"
                  .encode("cp1252"))
    r = extract_file(str(f))
    assert r["sheets"][0]["rows"][1] == ["Date", "Remarks", "Debit", "Credit", "Balance"]
    assert r["sheets"][0]["rows"][2][1] == "CAFÉ"
    assert any("Windows-1252" in w for w in r["warnings"]) and any("';'" in w for w in r["warnings"])


def test_html_saved_as_xls(tmp_path):
    f = tmp_path / "statement.xls"
    f.write_text("<html><body><table><tr><td>Account</td><td>XXXX1234</td></tr>"
                 "<tr><th>Txn Date</th><th>Narration</th><th>Debit</th><th>Credit</th><th>Balance</th></tr>"
                 "<tr><td>01/04/2025</td><td>UPI/123<br/>SHOP</td><td>1,000.00</td><td></td><td>9,000.00</td></tr>"
                 "</table></body></html>", encoding="utf-8")
    assert sniff(f) is FileType.HTML
    r = extract_file(str(f))
    assert r["kind"] == "xls"
    sheet = r["sheets"][0]
    assert sheet["header_guess"] == 1
    assert sheet["rows"][2] == ["01/04/2025", "UPI/123 SHOP", "1,000.00", None, "9,000.00"]


def test_missing_file_is_not_found(tmp_path):
    with pytest.raises(WorkerError) as e:
        extract_file(str(tmp_path / "nope.csv"))
    assert e.value.code == "not_found" and e.value.status == 404


@pytest.mark.parametrize("content", [b"\x89PNG\r\n\x1a\n\x00\x00\x00", b"PK\x03\x04not really a zip",
                                     b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 600])
def test_unsupported_files(tmp_path, content):
    f = tmp_path / "x.bin"
    f.write_bytes(content)
    with pytest.raises(WorkerError) as e:
        extract_file(str(f))
    assert e.value.code == "unsupported_file"
