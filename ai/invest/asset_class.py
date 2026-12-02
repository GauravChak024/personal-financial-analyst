"""A fund's asset class for tax, from casparser's offline fund database, else from its name.

specified_mf describes the fund only: whether a purchase is taxed that way also depends on its date, which Node checks.
"""

from __future__ import annotations

import re
from functools import lru_cache

EQUITY_WORDS = re.compile(
    r"equity|flexi ?cap|large ?cap|mid ?cap|small ?cap|multi ?cap|elss|tax ?saver|focused|value fund|contra|"
    r"dividend yield|arbitrage|nifty|sensex|bluechip|opportunit", re.I)
DEBT_WORDS = re.compile(
    r"liquid|overnight|gilt|money market|debt|bond|duration|corporate|banking (?:and|&) psu|credit risk|floater|"
    r"target maturity|\bsdl\b|g-?sec|income fund|treasury|savings fund", re.I)
NON_EQUITY_OTHER = re.compile(r"gold|silver|fund of funds?|\bfof\b|overseas|international|hybrid", re.I)


def classify(name: str, isin: str | None, amfi_type: str | None = None) -> tuple[str, str]:
    """(asset_class, asset_class_source) for one scheme. `amfi_type` is casparser's `Scheme.type` if it has one."""
    meta = _lookup(isin) if isin else None
    tax_type = (meta or {}).get("type") or (amfi_type if amfi_type in ("EQUITY", "DEBT") else None)
    if tax_type:
        return _from_amfi(tax_type, (meta or {}).get("sebi_category") or "", name), "amfi"
    return _from_name(name)


def _from_amfi(tax_type: str, category: str, name: str) -> str:
    fof = "fof" in category.lower() or bool(re.search(r"fund of funds?|\bfof\b", name, re.I))
    if tax_type == "EQUITY":
        return "debt_mf_other" if fof else "equity_mf"
    cat = category.lower()
    debt_heavy_fof = fof and bool(DEBT_WORDS.search(name)) and not re.search(r"gold|silver|overseas|international",
                                                                              name, re.I)
    if "conservative hybrid" in cat or debt_heavy_fof:
        return "specified_mf"
    if fof or "gold" in cat or "hybrid" in cat or NON_EQUITY_OTHER.search(name):
        return "debt_mf_other"
    if cat.startswith("debt scheme") or cat in ("income", "gilt") or DEBT_WORDS.search(name) or \
            "index funds" in cat or "etf" in cat:
        return "specified_mf"
    return "debt_mf_other"


def _from_name(name: str) -> tuple[str, str]:
    if re.search(r"conservative hybrid", name, re.I):
        return "specified_mf", "name"
    if NON_EQUITY_OTHER.search(name):
        return "debt_mf_other", "name"
    if EQUITY_WORDS.search(name):
        return "equity_mf", "name"
    if DEBT_WORDS.search(name):
        return "specified_mf", "name"
    return "other", "unknown"


@lru_cache(maxsize=4096)
def _lookup(isin: str) -> dict | None:
    """{type, sebi_category} from casparser's offline ISIN database, or None."""
    try:
        from casparser_isin import MFISINDb

        with MFISINDb() as db:
            rows = db.run_query("SELECT type, sebi_category FROM scheme WHERE isin = :isin ORDER BY id DESC",
                                {"isin": isin})
    except Exception:  # noqa: BLE001 — a missing or broken database means "not found", never a failed import
        return None
    return rows[0] if rows else None


@lru_cache(maxsize=4096)
def nav_2018_01_31(isin: str | None) -> float | None:
    """The scheme's NAV on 31 Jan 2018 (grandfathering FMV for units bought before 1 Feb 2018), if the database has
    it. Offline: casparser's bundled table."""
    if not isin:
        return None
    try:
        from casparser_isin import MFISINDb

        with MFISINDb() as db:
            nav = db.nav_lookup(isin)
    except Exception:  # noqa: BLE001
        return None
    return float(nav) if nav is not None else None
