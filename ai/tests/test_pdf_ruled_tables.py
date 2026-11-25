"""Ruled-table PDFs from real banks: summary boxes next to the transaction table, header names missing, '-' cells."""

from ai.extract.cells import Row, text
from ai.extract.pdf_reader import name_missing_columns, transaction_tables


def test_dash_placeholder_is_an_empty_cell():
    assert [text(v) for v in ("-", " -- ", "–", "—", "-25.00", "A-1")] == [None, None, None, None, "-25.00", "A-1"]


def test_transaction_table_family_wins_over_summary_boxes():
    summary: list[Row] = [["Account", "Balance"], ["SB", "15,000.00"], ["CA", None]]
    page2: list[Row] = [[None, None, None, "Balance"], ["13/09/2026", "UPI/DR/1", "5,000.00", "10,000.00"]]
    page3: list[Row] = [["25/09/2026", "INTEREST CREDIT", "71.00", "10,071.00"], ["29/09/2026", "UPI/CR/2", "5,000.00", "15,071.00"]]
    fam = transaction_tables([(1, summary), (2, page2), (3, page3)])
    assert [p for p, _ in fam] == [2, 3]
    assert transaction_tables([(1, summary)]) == []  # no dated rows: fall back to the text reader


def test_header_row_with_lost_names_gets_placeholders():
    rows: list[Row] = [[None, None, None, None, "Balance"], ["13/09/2026", "13/09/2026", "UPI/DR/1", "5,000.00", "10,000.00"]]
    assert name_missing_columns(rows)[0] == ["Column 1", "Column 2", "Column 3", "Column 4", "Balance"]
    full: list[Row] = [["Date", "Details", "Amount", "Balance"], ["01/09/2026", "X", "1.00", "2.00"]]
    assert name_missing_columns(full) == full
