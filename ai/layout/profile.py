"""A statement layout: which column is which, and how dates and amounts are written."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

AMOUNT_STYLES = ["debit_credit_columns", "signed_amount", "amount_with_dr_cr_suffix"]

DateFormat = Literal["%d/%m/%y", "%d/%m/%Y", "%d %b %Y", "%d-%m-%Y %H:%M:%S", "%d-%m-%Y", "%Y-%m-%d",
                     "%Y-%m-%d %H:%M:%S", "%d-%b-%Y", "%d-%b-%y", "%d %b %y"]  # = ai.values.DATE_FORMATS (a test keeps them equal)


class LayoutProfile(BaseModel):
    version: Literal[1] = 1
    header_line: int  # 1-based line of the header within the sheet's rows
    date_column: str
    date_format: DateFormat
    narration_column: str
    amount_style: Literal["debit_credit_columns", "signed_amount", "amount_with_dr_cr_suffix"]
    debit_column: str | None
    credit_column: str | None
    amount_column: str | None
    balance_column: str | None
    number_format: Literal["plain", "indian_commas"]
    multiline_narration: bool
