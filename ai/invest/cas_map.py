"""casparser's result in our shape. The investor's name, PAN, email and address are left out."""

from __future__ import annotations

from decimal import Decimal

from ai.invest.asset_class import classify, nav_2018_01_31
from ai.invest.money import iso_date, number, paise

TYPE_MAP = {
    "PURCHASE": "purchase", "PURCHASE_SIP": "purchase",
    "REDEMPTION": "redemption",
    "SWITCH_IN": "switch_in", "SWITCH_IN_MERGER": "switch_in",
    "SWITCH_OUT": "switch_out", "SWITCH_OUT_MERGER": "switch_out",
    "DIVIDEND_REINVEST": "dividend_reinvest",
    "STAMP_DUTY_TAX": "stamp_duty",
    "STT_TAX": "stt",
}
UNITS_TOLERANCE = Decimal("0.002")  # closing balance vs opening + transactions (statements print 3 decimals)


def to_contract(data) -> dict:
    """casparser CASData (CAMS/KFin) or NSDLCASData (NSDL/CDSL) in our shape."""
    if hasattr(data, "folios"):
        folios, checks = _rta_folios(data.folios)
        source, cas_type = _enum(data.file_type), _enum(data.cas_type)
        equities: list[dict] = []
    else:
        folios, equities = _demat_holdings(data.accounts)
        checks = []
        source, cas_type = _enum(data.file_type), "holdings"
    period = data.statement_period
    schemes = [s for f in folios for s in f["schemes"]]
    return {
        "statement_period": {"from": iso_date(period.from_), "to": iso_date(period.to)},
        "source": source,  # cams | kfintech | nsdl | cdsl
        "cas_type": cas_type,  # detailed | summary | holdings (depository CAS: no transactions)
        "folios": folios,
        "equities": equities,
        "totals": {
            "folios": len(folios),
            "schemes": len(schemes),
            "transactions": sum(len(s["transactions"]) for s in schemes),
            "valuation_paise": sum(s["valuation_paise"] or 0 for s in schemes),
            "cost_paise": sum(s["cost_paise"] or 0 for s in schemes),
            "equity_value_paise": sum(e["value_paise"] or 0 for e in equities),
        },
        "checks": checks,
        "warnings": [_mask_warning(w) for w in data.parse_warnings],
    }


def _rta_folios(folios) -> tuple[list[dict], list[dict]]:
    out, checks = [], []
    for f in folios:
        schemes = []
        for s in f.schemes:
            schemes.append(_scheme(s))
            if s.transactions:
                ok = abs(s.close - s.close_calculated) <= UNITS_TOLERANCE
                checks.append({"name": f"units add up: folio {f.folio}, {s.scheme[:60]}", "ok": ok})
        out.append({"folio": f.folio, "amc": f.amc, "schemes": schemes})
    return out, checks


def _scheme(s) -> dict:
    asset_class, source = classify(s.scheme, s.isin, s.type)
    v = s.valuation
    return {
        "name": s.scheme,
        "isin": s.isin,
        "amfi_code": s.amfi,
        "asset_class": asset_class,
        "asset_class_source": source,
        "rta": s.rta,
        "transactions": [_transaction(t) for t in s.transactions],
        "open_units": number(s.open),
        "close_units": number(s.close),
        "nav": number(v.nav),
        "valuation_date": iso_date(v.date),
        "valuation_paise": paise(v.value),
        "cost_paise": paise(v.cost),
        "nav_2018_01_31": nav_2018_01_31(s.isin),
    }


def _transaction(t) -> dict:
    raw = _enum(t.type).upper()
    return {
        "date": iso_date(t.date),
        "type": TYPE_MAP.get(raw, "other"),
        "raw_type": raw,
        "units": number(t.units),
        "nav": number(t.nav),
        "amount_paise": paise(t.amount),
    }


def _demat_holdings(accounts) -> tuple[list[dict], list[dict]]:
    """Depository CAS: MF holdings become schemes without transactions (one folio per printed folio, else
    "demat"); equities are listed separately. No transactions, so nothing to reconcile."""
    by_folio: dict[str, list[dict]] = {}
    equities = []
    for acc in accounts:
        for mf in acc.mutual_funds:
            asset_class, source = classify(mf.name or "", mf.isin, mf.type)
            by_folio.setdefault(mf.folio or "demat", []).append({
                "name": mf.name, "isin": mf.isin, "amfi_code": mf.amfi, "asset_class": asset_class,
                "asset_class_source": source, "rta": None, "transactions": [], "open_units": None,
                "close_units": number(mf.balance), "nav": number(mf.nav), "valuation_date": None,
                "valuation_paise": paise(mf.value), "cost_paise": paise(mf.total_cost),
                "nav_2018_01_31": nav_2018_01_31(mf.isin)})
        for eq in acc.equities:
            equities.append({"isin": eq.isin, "name": eq.name, "units": number(eq.num_shares),
                             "price": number(eq.price), "value_paise": paise(eq.value)})
    folios = [{"folio": k, "amc": None, "schemes": v} for k, v in by_folio.items()]
    return folios, equities


def _enum(value) -> str:
    """casparser stores some enums as values (use_enum_values) and some as members."""
    return str(getattr(value, "value", value)).lower()


def _mask_warning(w: str) -> str:
    """casparser warnings quote statement lines (a scheme header can carry a name); keep the message, drop quotes."""
    cut = w.find(": '")
    return w[:cut] if cut > 0 else w[:200]
