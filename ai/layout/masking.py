"""Hides personal details in a sample before a model sees it: digits become 9, unknown words become NAME. Dates, amounts
and the header stay as they are.
"""

from __future__ import annotations

import re

from ai.extract.cells import Cell, Row
from ai.values import amount, is_date_like

# Words that carry structure, not identity. Lower-case; anything else alphabetic becomes NAME.
VOCAB = frozenset("""
a ac acct account ach address amount and atm autopay balance bank bil bill billpay branch by ca card cash charge
charges cheque chq closing code computer correct cr credit current customer date debit deemed deposit description
details discrepancy dr ecs emi entries fee for from fund generated gst ib ifsc imps in inb int interest is loan mandate
mb micr mmt mobile name narration nach neft no nfs number of onl opening page paid particulars payment pd period pos
p2a p2m ref refund remarks rev reversal rtgs salary savings self si statement sb tax the this to total trf transaction
transfer txn upi upto value wdl withdrawal
""".split())

_TOKEN = re.compile(r"[A-Za-z0-9]+|[^A-Za-z0-9]+")
_PART = re.compile(r"[A-Za-z]+|\d+")
_HANDLE = re.compile(r"[A-Za-z0-9._]+@([A-Za-z0-9]+)")
_NAMES = re.compile(r"NAME(?:[ .]+NAME)+")


def mask_rows(rows: list[Row], header_index: int) -> list[Row]:
    return [list(row) if i == header_index else [mask_cell(c) for c in row] for i, row in enumerate(rows)]


def mask_cell(cell: Cell) -> Cell:
    if not cell:
        return cell
    if is_date_like(cell):
        return cell
    a = amount(cell)
    if a and (a.suffix or a.has_commas or a.has_fraction or a.int_digits < 8):
        return cell
    return mask_text(cell)


def mask_text(text: str) -> str:
    text = _HANDLE.sub(lambda m: "NAME@" + m.group(1), text)
    out: list[str] = []
    for tok in _TOKEN.findall(text):
        keep = not tok.isalnum() or tok == "NAME" or tok.lower() in VOCAB or (out and out[-1].endswith("@"))
        out.append(tok if keep else _PART.sub(_mask_part, tok))  # "ybl" after "@" is the UPI app, not a person
    return _NAMES.sub("NAME", "".join(out))


def _mask_part(m: re.Match) -> str:
    part = m.group(0)
    if part.isdigit():
        return "9" * len(part)
    if set(part) <= {"X", "x"}:  # already masked by the bank (XXXXXXXX4821)
        return part
    return "NAME"
