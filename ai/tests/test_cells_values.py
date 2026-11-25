"""The contract's cell rules and the single-cell recognisers (dates, amounts)."""

from datetime import date, datetime, time
from typing import get_args

from ai.extract import cells
from ai.layout.profile import DateFormat
from ai.values import DATE_FORMATS, amount, date_formats, is_date_like, is_number_like


def test_text_is_trimmed_and_collapsed():
    assert cells.text("  NEFT CR-\n  ACME   LTD ") == "NEFT CR- ACME LTD"
    assert cells.text("   ") is None
    assert cells.text(None) is None


def test_excel_numbers_are_plain_decimals():
    assert cells.number(1386.5) == "1386.5"
    assert cells.number(112400.0) == "112400"
    assert cells.number(-25000.75) == "-25000.75"
    assert cells.number(112400) == "112400"
    assert cells.number(1e-7) == "0.0000001"
    assert cells.number(1.5e12) == "1500000000000"
    assert cells.number(0.1 + 0.2) == "0.30000000000000004"  # shortest round-trip digits, no rounding invented
    assert cells.number(-0.0) == "0"


def test_excel_dates():
    assert cells.native(datetime(2025, 4, 1)) == "2025-04-01"
    assert cells.native(datetime(2025, 4, 1, 14, 25, 5)) == "2025-04-01 14:25:05"
    assert cells.native(date(2025, 4, 1)) == "2025-04-01"
    assert cells.native(time(9, 30)) == "09:30:00"


def test_rows_drop_trailing_empties():
    assert cells.trim_row(["a", None, "b", None, None]) == ["a", None, "b"]
    assert cells.trim_row([None, None]) == []
    assert cells.trim_trailing_empty_rows([["a"], [], ["b"], [], []]) == [["a"], [], ["b"]]


def test_date_formats_match_the_profile_enum():
    assert tuple(DATE_FORMATS) == get_args(DateFormat)


def test_date_recognition():
    assert date_formats("01/04/25") == ["%d/%m/%y"]
    assert date_formats("01/04/2025") == ["%d/%m/%Y"]
    assert date_formats("03 Apr 2025") == ["%d %b %Y"]
    assert date_formats("02-04-2025 14:25:25") == ["%d-%m-%Y %H:%M:%S"]
    assert date_formats("2025-04-01") == ["%Y-%m-%d"]
    assert date_formats("Date") == []
    assert is_date_like("01-Apr-25")  # date-like, though not a supported profile format
    assert not is_date_like("1,386.00")
    assert not is_date_like("NEFT CR-CITI0000001")


def test_amount_shapes():
    a = amount("2800.00 Dr")
    assert a and a.suffix == "dr" and a.paise == 280000 and not a.negative
    a = amount("1,12,400.00")
    assert a and a.has_commas and a.indian_grouping and a.paise == 11240000
    a = amount("-25000.75")
    assert a and a.negative and a.paise == 2500075
    assert amount("12,400.00").indian_grouping is False  # valid in both styles  # type: ignore[union-attr]
    assert amount("₹ 1,386").paise == 138600  # type: ignore[union-attr]
    assert not is_number_like("UPI/123")
    assert not is_number_like("")


def test_letter_spaced_amounts_from_pdfs():
    from ai.values import amount, unspace
    assert unspace("1 2 8 Dr.") == "128 Dr."
    a = amount("1 2 8 Dr.")
    assert a is not None and a.paise == 12800 and a.suffix == "dr"
    assert unspace("100 200") == "100 200" and amount("100 200") is None  # two numbers: never glued


def test_month_name_dates_with_dashes():
    from ai.values import date_formats
    assert "%d-%b-%Y" in date_formats("01-Apr-2025")
    assert "%d-%b-%y" in date_formats("01-Apr-25")
    assert "%d %b %y" in date_formats("01 Apr 25")
