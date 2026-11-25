"""Seven statement layouts the model's examples never show, from the same made-up year.

They cover signed amounts, native Excel dates, an old .xls, wrapped details, ruled and borderless PDFs, and shuffled columns.
Run: python -m evals.synthetic.unseen [--seed 7]
"""

from __future__ import annotations

import argparse
import csv
from datetime import timedelta
from pathlib import Path

from evals.synthetic.generate import ACCOUNTS, PERSON, Gen, Txn, inr, plain
from evals.synthetic.pdf_writer import Page, write_pdf
from evals.synthetic.xls_writer import write_xls

PDF_TXNS = 60  # PDFs carry the first 60 transactions: several pages, small files


def _gold(header_line, date_column, date_format, narration_column, amount_style, number_format, multiline,
          debit=None, credit=None, amount=None, balance=None) -> dict:
    return dict(header_line=header_line, date_column=date_column, date_format=date_format,
                narration_column=narration_column, amount_style=amount_style, debit_column=debit,
                credit_column=credit, amount_column=amount, balance_column=balance, number_format=number_format,
                multiline_narration=multiline)


GOLD = {
    "u1_signed.csv": _gold(3, "Tran. Date", "%Y-%m-%d", "Remarks", "signed_amount", "plain", False,
                           amount="Amount (INR)", balance="Avl. Balance (INR)"),
    "u2_native.xlsx": _gold(7, "Transaction Date", "%Y-%m-%d", "Particulars", "debit_credit_columns", "plain", False,
                            debit="Withdrawals", credit="Deposits", balance="Balance"),
    "u3_card.xls": _gold(4, "Transaction Date", "%d-%m-%Y", "Details", "amount_with_dr_cr_suffix", "indian_commas",
                         False, amount="Amount (Rs)"),
    "u4_paid_in_out.csv": _gold(1, "Txn Dt", "%d/%m/%Y", "Particulars", "debit_credit_columns", "indian_commas",
                                True, debit="Paid Out", credit="Paid In", balance="Running Bal."),
    "u5_ruled.pdf": _gold(1, "Tran Date", "%d-%m-%Y", "Particulars", "debit_credit_columns", "plain", False,
                          debit="Debit", credit="Credit", balance="Balance"),
    # wrapped, but the PDF reader joins the lines itself
    "u6_borderless.pdf": _gold(5, "Date", "%d/%m/%Y", "Narration", "debit_credit_columns", "indian_commas", False,
                               debit="Withdrawal (Dr)", credit="Deposit (Cr)", balance="Balance"),
    "u7_reordered.csv": _gold(1, "Date", "%d %b %Y", "Description", "debit_credit_columns", "plain", False,
                              debit="Debit (Rs.)", credit="Credit (Rs.)", balance="Balance (Rs.)"),
}


def _out_in(t: Txn, fmt) -> tuple[str, str]:
    return (fmt(t.amount_paise) if t.amount_paise < 0 else "", fmt(t.amount_paise) if t.amount_paise > 0 else "")


def _wrap(text: str, width: int) -> list[str]:
    return [text[i:i + width] for i in range(0, len(text), width)] or [""]


def u1_signed(path: Path, txns: list[Txn]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow([f"Savings account XXXXXX{ACCOUNTS['hdfc']['last4']} - {PERSON}"])
        w.writerow([f"From {txns[0].when:%Y-%m-%d} to {txns[-1].when:%Y-%m-%d}"])
        w.writerow(["Tran. Date", "Ref. No.", "Remarks", "Amount (INR)", "Avl. Balance (INR)"])
        for t in txns:
            sign = "-" if t.amount_paise < 0 else ""
            w.writerow([f"{t.when:%Y-%m-%d}", t.ref or "NA", t.narration, sign + plain(t.amount_paise),
                        plain(t.balance_paise or 0)])


def u2_native(path: Path, txns: list[Txn]) -> None:
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Account Statement"
    for line in (["Bank of Example"], ["Customer Name", PERSON], ["Address", "ANDHERI EAST, MUMBAI"],
                 ["Account No", f"XXXXXX{ACCOUNTS['hdfc']['last4']}"],
                 ["Period", f"{txns[0].when:%d/%m/%Y} - {txns[-1].when:%d/%m/%Y}"], []):
        ws.append(line)
    ws.append(["Value Date", "Transaction Date", "Cheque No", "Particulars", "Withdrawals", "Deposits", "Balance"])
    for t in txns:
        d = t.when.replace(hour=0, minute=0, second=0)
        ws.append([d + timedelta(days=1 if t.channel == "NEFT" else 0), d, None, t.narration,
                   -t.amount_paise / 100 if t.amount_paise < 0 else None,
                   t.amount_paise / 100 if t.amount_paise > 0 else None, (t.balance_paise or 0) / 100])
    wb.save(path)


def u3_card(path: Path, txns: list[Txn]) -> None:
    rows: list[list] = [["Credit Card Statement"], ["Card Number", "XXXX XXXX XXXX 4321"], []]
    rows.append(["Transaction Date", "Details", "Reward Points", "Amount (Rs)"])
    for t in txns:
        points = abs(t.amount_paise) // 10_000 if t.amount_paise < 0 else 0
        rows.append([f"{t.when:%d-%m-%Y}", t.narration, points,
                     f"{inr(t.amount_paise)} {'Dr' if t.amount_paise < 0 else 'Cr'}"])
    write_xls(path, {"Statement": rows})


def u4_paid_in_out(path: Path, txns: list[Txn]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Txn Dt", "Particulars", "Chq/Ref", "Paid Out", "Paid In", "Running Bal."])
        for t in txns:
            first, *rest = _wrap(t.narration, 30)
            out, inn = _out_in(t, inr)
            w.writerow([f"{t.when:%d/%m/%Y}", first, t.ref, out, inn, inr(t.balance_paise or 0)])
            for part in rest:
                w.writerow(["", part, "", "", "", ""])


def u5_ruled(path: Path, txns: list[Txn]) -> None:
    header = ["Tran Date", "Chq No", "Particulars", "Debit", "Credit", "Balance", "Init. Br"]
    xs = [30, 100, 150, 450, 540, 630, 730, 790]  # column edges
    pages, per_page = [], 18
    for start in range(0, len(txns), per_page):
        p = Page()
        p.text(30, 30, "STATEMENT OF ACCOUNT", 11)
        p.text(30, 45, f"{PERSON}  A/c XXXXXX{ACCOUNTS['sbi']['last4']}", 8)
        y = 60
        rows = [(header, 1)] + [([f"{t.when:%d-%m-%Y}", "", t.narration, *_out_in(t, plain),
                                  plain(t.balance_paise or 0), "1234"], 2 if len(t.narration) > 50 else 1)
                                for t in txns[start:start + per_page]]
        p.line(xs[0], y, xs[-1], y)
        for cells, lines in rows:
            h = 12 * lines + 4
            for i, value in enumerate(cells):
                parts = _wrap(value, 50) if i == 2 else [value]
                for k, part in enumerate(parts):
                    p.text(xs[i] + 3, y + 11 + 12 * k, part)
            y += h
            p.line(xs[0], y, xs[-1], y)
        for x in xs:
            p.line(x, 60, x, y)
        p.text(30, y + 20, f"Page {len(pages) + 1}", 7)
        pages.append(p)
    write_pdf(path, pages)


def u6_borderless(path: Path, txns: list[Txn]) -> None:
    header = ["Date", "Narration", "Chq/Ref No", "Withdrawal (Dr)", "Deposit (Cr)", "Balance"]
    left = [30, 100, 380]  # left-aligned columns
    right = [560, 660, 780]  # right edges of the amount columns
    pages, per_page = [], 24
    for start in range(0, len(txns), per_page):
        p = Page()
        y = 30
        if not pages:
            for line in ("Example Bank Ltd", f"Account holder: {PERSON}",
                         f"Account number: XXXXXXXX{ACCOUNTS['canara']['last4']}",
                         f"Statement period: {txns[0].when:%d/%m/%Y} to {txns[-1].when:%d/%m/%Y}"):
                p.text(30, y, line, 9)
                y += 14
        y += 6
        for i, name in enumerate(header):
            if i < 3:
                p.text(left[i], y, name, 8)
            else:
                p.text(right[i - 3], y, name, 8, right=True)
        for t in txns[start:start + per_page]:
            y += 13
            first, *rest = _wrap(t.narration, 48)
            p.text(left[0], y, f"{t.when:%d/%m/%Y}")
            p.text(left[1], y, first)
            p.text(left[2], y, t.ref[-10:])
            for i, value in enumerate((*_out_in(t, inr), inr(t.balance_paise or 0))):
                if value:
                    p.text(right[i], y, value, right=True)
            for part in rest:
                y += 11
                p.text(left[1], y, part)
        if start + per_page >= len(txns):
            p.text(30, y + 30, "This is a computer generated statement and does not require a signature.", 7)
        pages.append(p)
    write_pdf(path, pages)


def u7_reordered(path: Path, txns: list[Txn]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Sl", "Date", "Description", "Balance (Rs.)", "Credit (Rs.)", "Debit (Rs.)"])
        for n, t in enumerate(txns, 1):
            out, inn = _out_in(t, plain)
            w.writerow([n, f"{t.when:%d %b %Y}", t.narration, plain(t.balance_paise or 0), inn, out])


def write_all(out: Path, seed: int = 7) -> dict[str, Path]:
    g = Gen(seed)
    g.build()
    savings = [t for t in g.txns if t.account == "hdfc"]
    card = [t for t in g.txns if t.account == "hdfc_cc"]
    out.mkdir(parents=True, exist_ok=True)
    writers = {"u1_signed.csv": (u1_signed, savings), "u2_native.xlsx": (u2_native, savings),
               "u3_card.xls": (u3_card, card), "u4_paid_in_out.csv": (u4_paid_in_out, savings),
               "u5_ruled.pdf": (u5_ruled, savings[:PDF_TXNS]), "u6_borderless.pdf": (u6_borderless, savings[:PDF_TXNS]),
               "u7_reordered.csv": (u7_reordered, savings)}
    paths = {}
    for name, (write, txns) in writers.items():
        write(out / name, txns)
        paths[name] = out / name
    return paths


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    out = args.out or Path(__file__).parent / "out" / f"seed{args.seed}" / "unseen"
    for name, path in write_all(out, args.seed).items():
        print(f"{name}: {path.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
