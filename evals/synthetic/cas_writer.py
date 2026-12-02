"""Writes a made-up mutual-fund statement (CAS) as a PDF that casparser reads like a real CAMS one.

Fund names and ISINs are public; everything else is invented. A fund never crosses a page break.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from pathlib import Path

from evals.synthetic.pdf_writer import Page, write_pdf

PAGE_W, PAGE_H = 595, 842  # A4 portrait
TOP, BOTTOM, LINE = 40, 800, 12
X_DATE, X_TXN = 40, 100
R_AMOUNT, R_UNITS, R_PRICE, R_BALANCE = 380, 440, 500, 560  # right edges of the numeric columns


@dataclass
class Txn:
    date: date
    description: str
    amount: Decimal | None  # rupees; negative = paid out of the scheme (redemption / switch out)
    units: Decimal | None  # negative = units leave the scheme; None for stamp duty / STT rows
    nav: Decimal | None


@dataclass
class Scheme:
    amc: str
    folio: str
    rta_code: str
    name: str  # as printed after "<code>-"
    isin: str
    transactions: list[Txn]
    nav_end: Decimal
    registrar: str = "CAMS"
    prior: list[Txn] = field(default_factory=list)  # before the period: not printed, sets the opening balance and cost

    @property
    def open_units(self) -> Decimal:
        return sum((t.units or Decimal(0) for t in self.prior), Decimal(0))

    @property
    def close_units(self) -> Decimal:
        return self.open_units + sum((t.units or Decimal(0)) for t in self.transactions)

    @property
    def cost(self) -> Decimal:
        """Cost of the units still held, FIFO (what CAMS prints as Total Cost Value)."""
        lots: list[list[Decimal]] = []  # [units, nav]
        for t in self.prior + self.transactions:
            if t.units is None or t.nav is None:
                continue
            if t.units > 0:
                lots.append([t.units, t.nav])
                continue
            left = -t.units
            while left > 0 and lots:
                take = min(left, lots[0][0])
                lots[0][0] -= take
                left -= take
                if lots[0][0] == 0:
                    lots.pop(0)
        return sum((u * n for u, n in lots), Decimal(0)).quantize(Decimal("0.01"))

    @property
    def value(self) -> Decimal:
        return (self.close_units * self.nav_end).quantize(Decimal("0.01"))


@dataclass
class Investor:
    name: str = "ASHA VERMA"
    email: str = "asha.verma@example.com"
    address: tuple[str, ...] = ("12 SAMPLE NAGAR", "PUNE 411001")
    mobile: str = "+919900000000"
    pan: str = "AAAPV1234C"


@dataclass
class CAS:
    period: tuple[date, date]
    schemes: list[Scheme]
    investor: Investor = field(default_factory=Investor)


def money(v: Decimal) -> str:
    """Indian grouping, 2 decimals; negatives in parentheses."""
    s = f"{abs(v):.2f}"
    whole, frac = s.split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        whole = ",".join(groups) + "," + tail
    out = f"{whole}.{frac}"
    return f"({out})" if v < 0 else out


def units_text(v: Decimal) -> str:
    s = f"{abs(v):.3f}"
    return f"({s})" if v < 0 else s


def d(x: date) -> str:
    return x.strftime("%d-%b-%Y")


class _Writer:
    def __init__(self, cas: CAS):
        self.cas = cas
        self.pages: list[Page] = []
        self.page = Page(width=PAGE_W, height=PAGE_H)
        self.y = float(TOP)

    def new_page(self, cover: bool = False) -> None:
        self.page = Page(width=PAGE_W, height=PAGE_H)
        self.pages.append(self.page)
        self.page.text(430, 20, "CAMSCASWS", 6)
        self.y = TOP
        if cover:
            self._cover_block()
        self._column_header()

    def _cover_block(self) -> None:
        inv, (start, end) = self.cas.investor, self.cas.period
        self.page.text(220, 40, "Consolidated Account Statement", 11)
        self.page.text(220, 54, f"{d(start)} To {d(end)}", 8)
        self.y = 80
        for text in (f"Email Id: {inv.email}", inv.name, *inv.address, f"Mobile: {inv.mobile}"):
            self.line(30, text)
        self.y += LINE

    def _column_header(self) -> None:
        p, y = self.page, self.y
        p.text(X_DATE, y, "Date")
        p.text(X_TXN, y, "Transaction")
        for r, label in ((R_AMOUNT, "Amount"), (R_UNITS, "Units"), (R_PRICE, "Price"), (R_BALANCE, "Unit")):
            p.text(r, y, label, right=True)
        y += 9
        for r, label in ((R_AMOUNT, "(INR)"), (R_PRICE, "(INR)"), (R_BALANCE, "Balance")):
            p.text(r, y, label, right=True)
        self.y = y + 2 * LINE

    def line(self, x: float, text: str, size: float = 8) -> None:
        self.page.text(x, self.y, text, size)
        self.y += LINE

    def ensure(self, lines: int) -> None:
        if self.y + lines * LINE > BOTTOM:
            self.new_page()

    def scheme(self, s: Scheme, new_folio: bool, new_amc: bool) -> None:
        self.ensure(len(s.transactions) + 9)
        inv = self.cas.investor
        if new_amc:
            self.line(30, s.amc, 9)
        if new_folio:
            self.line(30, f"Folio No: {s.folio}     PAN: {inv.pan}     KYC: OK  PAN: OK")
            self.line(30, inv.name)
        self.line(30, f"{s.rta_code}-{s.name} - ISIN: {s.isin} (Advisor: DIRECT) Registrar : {s.registrar}")
        self.line(30, f"Opening Unit Balance: {s.open_units:.3f}")
        balance = s.open_units
        for t in s.transactions:
            p, y = self.page, self.y
            p.text(X_DATE, y, d(t.date))
            p.text(X_TXN, y, t.description)
            if t.amount is not None:
                p.text(R_AMOUNT, y, money(t.amount), right=True)
            if t.units is not None:
                balance += t.units
                p.text(R_UNITS, y, units_text(t.units), right=True)
                if t.nav is not None:
                    p.text(R_PRICE, y, f"{t.nav:.4f}", right=True)
                p.text(R_BALANCE, y, f"{balance:.3f}", right=True)
            self.y += LINE
        end = self.cas.period[1]
        self.line(30, f"Closing Unit Balance: {s.close_units:.3f}")
        self.line(30, f"NAV on {d(end)}: INR {s.nav_end:.4f}")
        self.line(30, f"Total Cost Value: {money(s.cost)}")
        self.line(30, f"Valuation on {d(end)}: INR {money(s.value)}")
        self.y += LINE


def write_cas(path: Path, cas: CAS, password: str | None = None) -> None:
    w = _Writer(cas)
    w.new_page(cover=True)
    prev_amc = prev_folio = None
    for s in cas.schemes:
        new_amc = s.amc != prev_amc
        new_folio = new_amc or s.folio != prev_folio
        w.scheme(s, new_folio, new_amc)
        prev_amc, prev_folio = s.amc, s.folio
    write_pdf(path, w.pages, password=password)
