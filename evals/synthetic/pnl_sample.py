"""The made-up investor's share sales in 2025-26: long and short term, one loss, one bought before 2018 and one intraday."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal


@dataclass(frozen=True)
class Lot:
    symbol: str
    isin: str
    buy_date: date
    sell_date: date
    quantity: int
    buy_price: Decimal
    sell_price: Decimal
    fmv_price: Decimal | None = None  # price on 31 Jan 2018, for shares bought before 1 Feb 2018
    intraday: bool = False

    @property
    def buy_value(self) -> Decimal:
        return self.buy_price * self.quantity

    @property
    def sell_value(self) -> Decimal:
        return self.sell_price * self.quantity

    @property
    def profit(self) -> Decimal:
        return self.sell_value - self.buy_value

    @property
    def fmv_value(self) -> Decimal | None:
        return self.fmv_price * self.quantity if self.fmv_price is not None else None

    @property
    def long_term(self) -> bool:
        """Held more than 12 months (the listed-equity rule the broker labels its sections with)."""
        d = self.buy_date
        anniversary = date(d.year + 1, d.month, min(d.day, 28) if d.month == 2 else d.day)
        return self.sell_date > anniversary


LOTS = [
    Lot("INFY", "INE009A01021", date(2024, 3, 12), date(2025, 6, 18), 40, Decimal("1612.40"), Decimal("1588.90")),
    Lot("RELIANCE", "INE002A01018", date(2025, 1, 10), date(2025, 9, 5), 60, Decimal("1251.75"), Decimal("1389.20")),
    Lot("TCS", "INE467B01029", date(2017, 6, 1), date(2025, 11, 20), 80, Decimal("1180.00"), Decimal("3215.60"),
        fmv_price=Decimal("1520.35")),
    Lot("HDFCBANK", "INE040A01034", date(2025, 7, 1), date(2026, 2, 15), 50, Decimal("2004.10"), Decimal("1890.55")),
    Lot("ITC", "INE154A01025", date(2023, 5, 2), date(2026, 3, 10), 300, Decimal("421.30"), Decimal("406.85")),
]
INTRADAY = [Lot("TATAMOTORS", "INE155A01022", date(2025, 8, 21), date(2025, 8, 21), 100, Decimal("1012.50"),
                Decimal("1018.25"), intraday=True)]


def short_term_profit() -> Decimal:
    return sum((lot.profit for lot in LOTS if not lot.long_term), Decimal(0))


def long_term_profit() -> Decimal:
    return sum((lot.profit for lot in LOTS if lot.long_term), Decimal(0))


def intraday_profit() -> Decimal:
    return sum((lot.profit for lot in INTRADAY), Decimal(0))
