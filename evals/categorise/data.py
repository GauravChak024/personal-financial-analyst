"""Made-up transactions for the categorisation eval, with their right categories.

The model chooses among all ~28 default categories, as in the app, not just the 14 this data uses.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import date

from ai.categorize.schemas import Category, Label, Txn
from evals.lib.synthetic import ensure_synthetic

_DEFAULTS = [
    ("Food delivery", "Swiggy, Zomato and other delivered food orders"),
    ("Restaurants", "Eating out: restaurants, cafes, bars"),
    ("Groceries", "Supermarkets, kirana, DMart, BigBasket, Instamart, Blinkit"),
    ("Rent", "House rent to a landlord"),
    ("Maintenance & society", "Society maintenance, repairs, household help"),
    ("Electricity & utilities", "Electricity, water, piped gas, LPG cylinder"),
    ("Mobile & internet", "Mobile recharge and bills, broadband, DTH"),
    ("Subscriptions", "Recurring digital services: Netflix, Spotify, Prime, apps"),
    ("Fuel", "Petrol, diesel, CNG at a fuel pump"),
    ("Cab & auto", "Uber, Ola, Rapido, auto-rickshaw"),
    ("Public transport & tolls", "Metro, bus, local train, FASTag tolls, parking"),
    ("Travel", "Flights, trains (IRCTC), hotels, holidays"),
    ("Shopping", "Amazon, Flipkart, Myntra, clothes, electronics"),
    ("Entertainment", "Movies, events, games"),
    ("Personal care", "Salon, grooming, cosmetics"),
    ("Insurance-Health", "Health insurance premium (section 80D)"),
    ("Medical", "Doctors, hospitals, pharmacy, diagnostics"),
    ("Education", "School and college fees, courses, books"),
    ("Gifts & donations", "Gifts, donations (section 80G)"),
    ("EMI", "Home, car, personal loan EMIs"),
    ("Bank charges", "Bank and card fees, charges, GST on charges, penalties"),
    ("Taxes", "Income tax, advance tax, property tax"),
    ("Tax-saving investments", "ELSS SIP, PPF, NPS, life insurance premium (section 80C)"),
    ("Investments", "Mutual funds, stocks, fixed and recurring deposits"),
    ("Salary", "Salary credited by an employer"),
    ("Interest", "Savings and deposit interest"),
    ("Refunds & cashback", "Refunds, reversals, cashback"),
    ("Other income", "Dividends, money received from others"),
    ("Cash", "ATM and cash withdrawals"),
    ("Uncategorised", "Nothing else fits"),
]
CATEGORIES = [Category(id=i + 1, name=n, description=d) for i, (n, d) in enumerate(_DEFAULTS)]
CAT_ID = {c.name: c.id for c in CATEGORIES}
CAT_NAME = {c.id: c.name for c in CATEGORIES}

# training-year name → unseen name; longest keys first so "SWIGGY INSTAMART" goes before "SWIGGY"
NOVEL = {
    "SWIGGY INSTAMART": "ZEPTO", "swiggyinstamart@ybl": "zepto.payments@ybl",
    "SWIGGY": "EATSURE", "swiggy@ybl": "eatsure@ybl",
    "ZOMATO": "MAGICPIN", "zomato@hdfcbank": "magicpin@axl",
    "DMART": "JIOMART", "dmart@icici": "jiomart@icici",
    "BIGBASKET": "NATURES BASKET", "bigbasket@hdfcbank": "naturesbasket@hdfcbank",
    "DOMINOS PIZZA": "BARBEQUE NATION", "MAINLAND CHINA": "PUNJAB GRILL",
    "SOCIAL BANDRA": "TOIT BREWPUB", "CAFE COFFEE DAY": "THIRD WAVE COFFEE",
    "HP PETROL PUMP ANDHERI": "INDIAN OIL COCO BANDRA",
    "AMAZON PAY INDIA BANGALORE": "CROMA RETAIL MUMBAI", "AMAZON PRIME MEMBERSHIP": "ZEE5 ANNUAL PLAN",
    "NETFLIX.COM": "YOUTUBE PREMIUM GOOGLE", "SPOTIFY INDIA": "JIOHOTSTAR",
    "RAMESH KULKARNI": "SUNITA DESHPANDE", "rameshk@okaxis": "sunitad@oksbi",
    "SBI HOME LOAN": "LIC HFL HOME LOAN", "ACME TECHNOLOGIES PVT LTD": "GLOBEX SOLUTIONS PVT LTD",
    "STAR HEALTH INSURANCE": "NIVA BUPA HEALTH",
}
# counterparties the generator stores in short form
NOVEL_COUNTERPARTY = {"AMAZON": "CROMA", "AMAZON PRIME": "ZEE5", "NETFLIX": "YOUTUBE PREMIUM",
                      "SPOTIFY": "JIOHOTSTAR", "HP PETROL": "INDIAN OIL", "STAR HEALTH": "NIVA BUPA"}
_NOVEL_RE = re.compile("|".join(re.escape(k) for k in sorted(NOVEL, key=len, reverse=True)))
_HANDLE = re.compile(r"[A-Za-z0-9._]+@[A-Za-z0-9]+")


@dataclass
class Row:
    txn: Txn
    gold: int  # category id
    month: str  # YYYY-MM

    def label(self) -> Label:
        return Label(**self.txn.model_dump(), category_id=self.gold)


def year(seed: int) -> list[Row]:
    out = ensure_synthetic(seed)
    truth = [json.loads(x) for x in (out / "truth.jsonl").read_text(encoding="utf-8").splitlines()]
    rows = []
    for i, t in enumerate(truth):
        if t["is_transfer"]:
            continue
        handle = _HANDLE.search(t["narration"]) if t["channel"] == "UPI" else None
        txn = Txn(id=seed * 100_000 + i, date=date.fromisoformat(t["when"][:10]), narration=t["narration"],
                  amount_paise=t["amount_paise"], channel=t["channel"], counterparty=t["counterparty"],
                  upi_handle=handle.group(0) if handle else None,
                  account_type="credit_card" if t["account"] == "hdfc_cc" else "savings")
        rows.append(Row(txn, CAT_ID[t["category"]], t["when"][:7]))
    return rows


def with_novel_merchants(rows: list[Row]) -> list[Row]:
    def swap(s: str | None) -> str | None:
        return None if s is None else _NOVEL_RE.sub(lambda m: NOVEL[m.group(0)], s)

    def swap_counterparty(s: str | None) -> str | None:
        return NOVEL_COUNTERPARTY.get(s or "", swap(s))

    return [Row(r.txn.model_copy(update={"narration": swap(r.txn.narration),
                                         "counterparty": swap_counterparty(r.txn.counterparty),
                                         "upi_handle": swap(r.txn.upi_handle), "id": r.txn.id + 50_000}),
                r.gold, r.month) for r in rows]
