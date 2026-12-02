"""`/extract-cas`: casparser on synthetic CAS PDFs."""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal

import pytest
from casparser.enums import CASFileType, FileType, TransactionType
from casparser.types import (CASData, DematAccount, DematOwner, Equity, Folio, InvestorInfo, MutualFund,
                             NSDLCASData, Scheme, SchemeValuation, StatementPeriod, TransactionData)
from fastapi.testclient import TestClient

from ai.invest import cas_map
from ai.invest.asset_class import classify
from ai.invest.money import iso_date, paise
from ai.worker import app
from evals.synthetic.cas_sample import FUNDS, TAX_YEAR, sample_cas
from evals.synthetic.cas_writer import Investor, write_cas
from evals.synthetic.pdf_writer import Page, write_pdf

client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)
SCHEME_KEYS = {"name", "isin", "amfi_code", "asset_class", "asset_class_source", "transactions", "close_units",
               "valuation_paise"}  # the contract's; extra ones are additive
TXN_TYPES = {"purchase", "redemption", "switch_in", "switch_out", "dividend_reinvest", "stamp_duty", "stt", "other"}


@pytest.fixture(scope="module")
def cas_pdf(tmp_path_factory):
    path = tmp_path_factory.mktemp("cas") / "cas.pdf"
    write_cas(path, sample_cas())
    return path


@pytest.fixture(scope="module")
def parsed(cas_pdf):
    r = client.post("/extract-cas", json={"path": str(cas_pdf)})
    assert r.status_code == 200, r.text
    return r.json()


def test_contract_shape(parsed):
    assert {"statement_period", "folios", "totals"} <= set(parsed)
    assert parsed["statement_period"] == {"from": "2024-04-01", "to": "2026-03-31"}
    assert parsed["source"] == "cams" and parsed["cas_type"] == "detailed"
    for f in parsed["folios"]:
        assert {"folio", "amc", "schemes"} <= set(f)
        for s in f["schemes"]:
            assert SCHEME_KEYS <= set(s)
            for t in s["transactions"]:
                assert {"date", "type", "units", "nav", "amount_paise"} <= set(t)
                assert t["type"] in TXN_TYPES and len(t["date"]) == 10


def test_values_match_the_generated_statement(parsed):
    cas = sample_cas()
    by_isin = {s["isin"]: s for f in parsed["folios"] for s in f["schemes"]}
    assert set(by_isin) == {f["isin"] for f in FUNDS.values()}
    for spec in cas.schemes:
        got = by_isin[spec.isin]
        assert got["close_units"] == float(spec.close_units)
        assert got["valuation_paise"] == paise(spec.value)
        assert got["cost_paise"] == paise(spec.cost)
        assert len(got["transactions"]) == len(spec.transactions)
        for g, t in zip(got["transactions"], spec.transactions):
            assert g["date"] == t.date.isoformat()
            assert g["amount_paise"] == paise(t.amount)
            assert g["units"] == (float(t.units) if t.units is not None else None)
    assert all(c["ok"] for c in parsed["checks"]) and len(parsed["checks"]) == 3
    assert parsed["totals"]["valuation_paise"] == sum(paise(s.value) or 0 for s in cas.schemes)
    assert parsed["warnings"] == []


def test_types_and_asset_classes(parsed):
    by_isin = {s["isin"]: s for f in parsed["folios"] for s in f["schemes"]}
    ppfas, liquid = by_isin[FUNDS["ppfas"]["isin"]], by_isin[FUNDS["hdfc_liquid"]["isin"]]
    assert ppfas["asset_class"] == "equity_mf" and ppfas["asset_class_source"] == "amfi"
    assert ppfas["amfi_code"] == "122639" and ppfas["nav_2018_01_31"] == pytest.approx(24.6526)
    assert liquid["asset_class"] == "specified_mf"
    kinds = [t["type"] for t in ppfas["transactions"]]
    assert kinds.count("purchase") == 24 and kinds.count("stamp_duty") == 24 and kinds.count("redemption") == 1
    red = next(t for t in ppfas["transactions"] if t["type"] == "redemption")
    assert red["units"] < 0 and red["amount_paise"] < 0  # signs follow the statement


def test_a_period_only_statement_carries_opening_balances(tmp_path):
    path = tmp_path / "fy.pdf"
    write_cas(path, sample_cas(TAX_YEAR))
    body = client.post("/extract-cas", json={"path": str(path)}).json()
    ppfas = next(s for f in body["folios"] for s in f["schemes"] if s["isin"] == FUNDS["ppfas"]["isin"])
    assert ppfas["open_units"] > 0 and all(t["date"] >= "2025-04-01" for t in ppfas["transactions"])
    assert all(c["ok"] for c in body["checks"])


def test_no_personal_details_leave_the_worker(parsed):
    text = json.dumps(parsed)
    inv = Investor()
    for secret in (inv.name, inv.email, inv.mobile, inv.pan, *inv.address, "ASHA", "VERMA"):
        assert secret not in text


def test_errors(tmp_path):
    protected = tmp_path / "locked.pdf"
    write_cas(protected, sample_cas(), password="AAAPV1234C")
    r = client.post("/extract-cas", json={"path": str(protected)})
    assert r.status_code == 422 and r.json()["code"] == "password_protected"

    other = tmp_path / "statement.pdf"
    page = Page()
    page.text(40, 40, "Statement of account 01/04/2025 to 31/03/2026")
    write_pdf(other, [page])
    r = client.post("/extract-cas", json={"path": str(other)})
    assert r.status_code == 415 and r.json()["code"] == "unsupported_file"

    csv = tmp_path / "x.csv"
    csv.write_text("a,b\n1,2\n", encoding="utf-8")
    assert client.post("/extract-cas", json={"path": str(csv)}).json()["code"] == "unsupported_file"
    assert client.post("/extract-cas", json={"path": str(tmp_path / "nope.pdf")}).status_code == 404


def _scheme(transactions, close="12.000") -> Scheme:
    return Scheme(scheme="Some Equity Fund - Growth", rta_code="X1", rta="CAMS", type="EQUITY", isin=None,
                  amfi=None, nominees=["NOMINEE PERSON"], advisor="ARN-1", open=Decimal(0), close=Decimal(close),
                  close_calculated=Decimal("12.000"),
                  valuation=SchemeValuation(date=date(2026, 3, 31), nav=Decimal("10"), value=Decimal("120")),
                  transactions=transactions)


def test_mapping_on_casparser_objects():
    txns = [TransactionData(date=date(2025, 5, 1), description="Purchase", amount=Decimal("100.00"),
                            units=Decimal("10.000"), nav=Decimal("10"), type=TransactionType.PURCHASE),
            TransactionData(date=date(2025, 6, 1), description="Bonus", units=Decimal("2.000"), type=TransactionType.BONUS)]
    data = CASData(statement_period=StatementPeriod(**{"from": "01-Apr-2025", "to": "31-Mar-2026"}),
                   folios=[Folio(folio="123 / 4", amc="X Mutual Fund", name="HOLDER NAME", PAN="ABCDE1234F",
                                 schemes=[_scheme(txns), _scheme(txns, close="13.000")])],
                   investor_info=InvestorInfo(name="HOLDER NAME", email="h@example.com", address="ADDR",
                                              mobile="+91"),
                   cas_type=CASFileType.DETAILED, file_type=FileType.KFINTECH)
    out = cas_map.to_contract(data)
    assert out["source"] == "kfintech"
    s = out["folios"][0]["schemes"][0]
    assert [t["type"] for t in s["transactions"]] == ["purchase", "other"]
    assert s["transactions"][1]["raw_type"] == "BONUS" and s["transactions"][1]["amount_paise"] is None
    assert s["asset_class"] == "equity_mf" and s["asset_class_source"] == "amfi"
    assert [c["ok"] for c in out["checks"]] == [True, False]  # second scheme's closing balance doesn't add up
    text = json.dumps(out)
    assert "HOLDER" not in text and "ABCDE1234F" not in text and "NOMINEE" not in text and "ARN-1" not in text


def test_mapping_a_depository_cas():
    acc = DematAccount(name="CDSL Demat", type="CDSL", dp_id="12081600", client_id="99999999", folios=1,
                       balance=Decimal("1000"), owners=[DematOwner(name="HOLDER NAME", PAN="ABCDE1234F")],
                       equities=[Equity(name="SOME LTD", isin="INE000A01020", num_shares=Decimal("5"),
                                        price=Decimal("100"), value=Decimal("500"))],
                       mutual_funds=[MutualFund.model_validate(
                           {"name": "PARAG PARIKH FLEXI CAP FUND - DIRECT PLAN GROWTH", "isin": "INF879O01027",
                            "balance": "5.5", "nav": "90.9091", "value": "500"})])
    period = StatementPeriod(**{"from": "01-Mar-2026", "to": "31-Mar-2026"})
    data = NSDLCASData(accounts=[acc], statement_period=period,
                       investor_info=InvestorInfo(name="HOLDER NAME", email="", address="ADDR", mobile=""),
                       file_type=FileType.CDSL)
    out = cas_map.to_contract(data)
    assert out["cas_type"] == "holdings" and out["source"] == "cdsl"
    assert out["folios"][0]["schemes"][0]["asset_class"] == "equity_mf"
    assert out["equities"] == [{"isin": "INE000A01020", "name": "SOME LTD", "units": 5.0, "price": 100.0,
                                "value_paise": 50000}]
    assert out["totals"]["equity_value_paise"] == 50000 and out["totals"]["transactions"] == 0
    assert "12081600" not in json.dumps(out) and "HOLDER" not in json.dumps(out)


@pytest.mark.parametrize("name,isin,want", [
    ("Parag Parikh Flexi Cap", "INF879O01027", ("equity_mf", "amfi")),
    ("ICICI Prudential Corporate Bond Fund", "INF109K016B1", ("specified_mf", "amfi")),
    ("Nippon India Gold Savings Fund", "INF204K01YC4", ("debt_mf_other", "amfi")),  # a FoF: not equity-oriented
    ("Some Conservative Hybrid Fund", "TEST-CH", ("specified_mf", "amfi")),
    ("Some Debt FoF", "TEST-DF", ("specified_mf", "amfi")),
    ("Some Multi Asset Allocation Fund", "TEST-MA", ("debt_mf_other", "amfi")),
    ("Imaginary Small Cap Fund - Growth", None, ("equity_mf", "name")),
    ("Imaginary Overnight Fund", None, ("specified_mf", "name")),
    ("Imaginary Gold ETF FoF", None, ("debt_mf_other", "name")),
    ("Imaginary Scheme", None, ("other", "unknown")),
])
def test_asset_class(name, isin, want, monkeypatch):
    import ai.invest.asset_class as ac

    fake = {"TEST-CH": {"type": "DEBT", "sebi_category": "Hybrid Scheme - Conservative Hybrid Fund"},
            "TEST-DF": {"type": "DEBT", "sebi_category": "Other Scheme - FoF Domestic"},
            "TEST-MA": {"type": "DEBT", "sebi_category": "Hybrid Scheme - Multi Asset Allocation"}}
    real = ac._lookup
    monkeypatch.setattr(ac, "_lookup", lambda i: fake.get(i) or real(i))
    assert classify(name, isin) == want


def test_money_helpers():
    assert paise(Decimal("4999.75")) == 499975 and paise("1,12,400.50") == 11240050 and paise("-2,100.00") == -210000
    assert paise(None) is None and paise("abc") is None
    assert iso_date("05-Apr-2025") == "2025-04-05" and iso_date("31/03/2026") == "2026-03-31"
    assert iso_date("") is None
