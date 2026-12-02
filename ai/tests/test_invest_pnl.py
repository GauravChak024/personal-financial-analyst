"""`/extract-tax-pnl`: lot table and sections, the model's column mapping."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

import ai.invest.tax_pnl as tax_pnl
from ai.errors import WorkerError
from ai.invest.pnl_lots import statement_totals
from ai.invest.money import paise
from ai.llm import LLMConfig, LLMReply
from ai.worker import app
from evals.synthetic.pnl_sample import LOTS, long_term_profit, short_term_profit
from evals.synthetic.pnl_writer import write_groww_like, write_zerodha_like

CFG = LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm")
ZERODHA = {"name_column": "Symbol", "isin_column": "ISIN", "buy_date_column": "Entry Date",
           "sell_date_column": "Exit Date", "quantity_column": "Quantity", "buy_value_column": "Buy Value",
           "sell_value_column": "Sell Value", "buy_price_column": None, "sell_price_column": None,
           "gain_column": "Profit", "fmv_column": "Fair Market Value"}
GROWW = {"name_column": "Stock name", "isin_column": "ISIN", "buy_date_column": "Buy date",
         "sell_date_column": "Sell date", "quantity_column": "Quantity", "buy_value_column": "Buy value",
         "sell_value_column": "Sell value", "buy_price_column": "Buy price", "sell_price_column": "Sell price",
         "gain_column": "Realised P&L", "fmv_column": None}


class FakeChat:
    def __init__(self, *answers: dict):
        self.answers = list(answers)
        self.calls: list[dict] = []

    def __call__(self, cfg, messages, schema, max_tokens=400):
        self.calls.append({"messages": messages, "schema": schema})
        answer = self.answers.pop(0)
        return LLMReply(answer, json.dumps(answer), "fake", 100, 20, 5)


@pytest.fixture(scope="module")
def files(tmp_path_factory):
    d = tmp_path_factory.mktemp("pnl")
    write_zerodha_like(d / "zerodha.xlsx")
    write_groww_like(d / "groww.xlsx")
    return d


def test_zerodha_like_lots_sections_and_checks(files):
    chat = FakeChat(ZERODHA)
    out = tax_pnl.extract_tax_pnl(str(files / "zerodha.xlsx"), CFG, chat=chat)
    assert len(chat.calls) == 1
    by_isin = {x["isin"]: x for x in out["lots"]}
    assert set(by_isin) == {lot.isin for lot in LOTS}  # the intraday trade and the MF sheet are left out
    for lot in LOTS:
        got = by_isin[lot.isin]
        assert got["buy_date"] == lot.buy_date.isoformat() and got["sell_date"] == lot.sell_date.isoformat()
        assert got["units"] == lot.quantity and got["cost_paise"] == paise(lot.buy_value)
        assert got["proceeds_paise"] == paise(lot.sell_value) and got["gain_paise"] == paise(lot.profit)
        assert got["statement_term"] == ("long" if lot.long_term else "short")
        assert got["asset_class"] == "listed_equity"
        assert got["fmv_2018_paise"] == (paise(lot.fmv_value) if lot.fmv_value is not None else None)
    assert out["totals"]["stcg_paise"] == paise(short_term_profit())
    assert out["totals"]["ltcg_paise"] == paise(long_term_profit())
    assert out["totals"]["speculative_paise"] == 57500
    assert all(c["ok"] for c in out["checks"]) and len(out["checks"]) == 3
    assert any("Intraday" in w for w in out["warnings"]) and any("Mutual Funds" in w for w in out["warnings"])
    assert out["profile"]["sheet"] == "Equity" and out["profile"]["gain_column"] == "Profit"


def test_the_model_sees_masked_names_and_a_kind_safe_schema(files):
    chat = FakeChat(ZERODHA)
    tax_pnl.extract_tax_pnl(str(files / "zerodha.xlsx"), CFG, chat=chat)
    text = chat.calls[0]["messages"][-1]["content"]
    assert "RELIANCE" not in text and "INE002A01018" not in text and "'ISIN'" in text
    props = chat.calls[0]["schema"]["properties"]
    assert "Entry Date" in props["buy_date_column"]["enum"] and "Entry Date" not in props["gain_column"]["enum"]
    assert props["isin_column"]["enum"] == ["ISIN", None]


def test_groww_like_without_term_labels(files):
    out = tax_pnl.extract_tax_pnl(str(files / "groww.xlsx"), CFG, chat=FakeChat(GROWW))
    assert len(out["lots"]) == len(LOTS) and all(x["statement_term"] is None for x in out["lots"])
    assert [c["name"] for c in out["checks"]] == ["lots found", "lots add up to the statement's short- + long-term totals"]
    assert all(c["ok"] for c in out["checks"])


def test_a_wrong_mapping_is_fed_back_once(files):
    wrong = {**ZERODHA, "gain_column": "Taxable Profit"}  # differs from sell − buy on the grandfathered lot
    swapped = {**GROWW, "buy_value_column": "Sell value", "sell_value_column": "Buy value"}
    chat = FakeChat(wrong, ZERODHA)
    out = tax_pnl.extract_tax_pnl(str(files / "zerodha.xlsx"), CFG, chat=chat)
    assert len(chat.calls) == 2 and out["profile"]["gain_column"] == "Profit"
    assert "is not sell minus buy" in chat.calls[1]["messages"][-1]["content"]
    with pytest.raises(WorkerError) as e:
        tax_pnl.extract_tax_pnl(str(files / "groww.xlsx"), CFG, chat=FakeChat(swapped, swapped))
    assert e.value.code == "invalid_profile"


def test_swapped_dates_are_named(files):
    swapped = {**GROWW, "buy_date_column": "Sell date", "sell_date_column": "Buy date"}
    chat = FakeChat(swapped, GROWW)
    tax_pnl.extract_tax_pnl(str(files / "groww.xlsx"), CFG, chat=chat)
    assert "swapped" in chat.calls[1]["messages"][-1]["content"]


def test_a_saved_profile_skips_the_model(files):
    first = tax_pnl.extract_tax_pnl(str(files / "zerodha.xlsx"), CFG, chat=FakeChat(ZERODHA))
    from ai.invest.pnl_profile import PnlProfile

    saved = PnlProfile.model_validate(first["profile"])
    again = tax_pnl.extract_tax_pnl(str(files / "zerodha.xlsx"), CFG, profile=saved, chat=FakeChat())
    assert again["notes"] == ["saved profile reused"] and again["lots"] == first["lots"]
    assert again["llm"]["model"] is None


def test_statement_totals():
    rows: list[list[str | None]] = [["Summary"], ["Short Term profit", "2569.5"], ["Long term P&L", "45,615.00"],
            ["Intraday/Speculative profit", "-12"], ["INFY", "INE009A01021", "2024-03-12", "2025-06-18", "40"]]
    assert statement_totals(rows) == {"stcg_paise": 256950, "ltcg_paise": 4561500, "speculative_paise": -1200}
    header: list[list[str | None]] = [["Symbol", "Qty"]]
    assert statement_totals(header) == {"stcg_paise": None, "ltcg_paise": None, "speculative_paise": None}


LLM = {"base_url": "http://127.0.0.1:8090/v1", "model": "llm"}


def test_route_and_errors(files, tmp_path, monkeypatch):
    monkeypatch.setattr(tax_pnl, "chat_json", FakeChat(GROWW))
    client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)
    r = client.post("/extract-tax-pnl", json={"path": str(files / "groww.xlsx"), "llm": LLM})
    assert r.status_code == 200, r.text
    assert {"lots", "totals", "profile", "checks"} <= set(r.json())
    empty = tmp_path / "empty.csv"
    empty.write_text("Name,Value\nA,1\n", encoding="utf-8")
    r = client.post("/extract-tax-pnl", json={"path": str(empty), "llm": LLM})
    assert r.status_code == 422 and r.json()["code"] == "invalid_profile"
    assert client.post("/extract-tax-pnl", json={"path": str(tmp_path / "no.xlsx"), "llm": LLM}).status_code == 404
