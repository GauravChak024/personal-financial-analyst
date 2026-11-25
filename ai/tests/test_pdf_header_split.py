"""Header cells printed close together in a borderless PDF are split by the columns of the data below them."""

from ai.extract.pdf_layout import Line, Word, rows_from_lines


def _line(page: int, top: float, *words: tuple[str, float]) -> Line:
    return Line(page, [Word(t, x, x + 6.0 * len(t), top, 10.0) for t, x in words])


def test_close_header_words_over_separate_columns_are_split():
    # "WithdrawalAmt. DepositAmt. ClosingBalance" with only one space between them (as in real HDFC PDFs)
    header = _line(1, 100, ("Date", 10), ("Narration", 70), ("WithdrawalAmt.", 300), ("DepositAmt.", 390), ("ClosingBalance", 460))
    body = [
        _line(1, 115, ("01/09/26", 10), ("UPI-SHOP", 70), ("100.00", 330), ("9,900.00", 490)),
        _line(1, 130, ("02/09/26", 10), ("NEFT-SALARY", 70), ("5,000.00", 400), ("14,900.00", 484)),
        _line(1, 145, ("03/09/26", 10), ("UPI-CAFE", 70), ("40.00", 336), ("14,860.00", 484)),
        _line(1, 160, ("04/09/26", 10), ("IMPS-REFUND", 70), ("60.00", 412), ("14,920.00", 484)),
    ]
    rows, _ = rows_from_lines([header] + body)
    assert rows[0] == ["Date", "Narration", "WithdrawalAmt.", "DepositAmt.", "ClosingBalance"]
    assert rows[1] == ["01/09/26", "UPI-SHOP", "100.00", None, "9,900.00"]
    assert rows[2] == ["02/09/26", "NEFT-SALARY", None, "5,000.00", "14,900.00"]


def test_two_word_header_over_one_column_stays_whole():
    header = _line(1, 100, ("Transaction", 10), ("Date", 79), ("Details", 160), ("Amount", 300))
    body = [_line(1, 115 + 15 * i, ("01/09/2026", 10), ("SHOP", 160), ("10.00", 300)) for i in range(5)]
    rows, _ = rows_from_lines([header] + body)
    assert rows[0] == ["Transaction Date", "Details", "Amount"]
