"""The known tax answer adds up, and the documents carry the same figures."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from ai.invest.cas import extract_cas
from ai.invest.form16 import extract_form16
from ai.invest.tax_pnl import extract_tax_pnl
from ai.llm import LLMConfig, LLMReply
from evals.synthetic import tax_year
from evals.synthetic.form16_samples import SAMPLES, printed_answer

ROOT = Path(__file__).resolve().parents[2]
CFG = LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm")
ZERODHA = {"name_column": "Symbol", "isin_column": "ISIN", "buy_date_column": "Entry Date",
           "sell_date_column": "Exit Date", "quantity_column": "Quantity", "buy_value_column": "Buy Value",
           "sell_value_column": "Sell Value", "buy_price_column": None, "sell_price_column": None,
           "gain_column": "Profit", "fmv_column": "Fair Market Value"}


def fake(answer: dict):
    return lambda cfg, messages, schema, max_tokens=400: LLMReply(answer, json.dumps(answer), "fake", 1, 1, 1)


@pytest.fixture(scope="module")
def year(tmp_path_factory):
    out = tmp_path_factory.mktemp("seed7")
    subprocess.run([sys.executable, str(ROOT / "evals" / "synthetic" / "generate.py"), "--seed", "7", "--out", str(out)],
                   check=True, capture_output=True)
    answer = tax_year.write(out, out / "truth.jsonl")
    return out / "tax", answer


def test_known_answer(year):
    _, a = year
    assert a["shortfall_paise"] == 12_570_00 and a["total_tax_paise"] == 3_05_070_00  # regression guard
    assert a["shortfall_paise"] == a["total_tax_paise"] - a["inputs"]["tds_paise"]["value"]
    assert a["regime"] == "new" and a["pack_version"]
    heads = {x["head"] for x in a["lots"]}
    assert heads == {"stcg_111a", "ltcg_112a", "slab"}
    assert a["working"]["special"]["ltcg_112a"]["exemption"] == 1_25_000_00  # 112A above the exemption


def test_cas_read_back_gives_the_same_mf_gains(year):
    tax, a = year
    parsed = extract_cas(str(tax / "cas.pdf"))
    got = []
    for f in parsed["folios"]:
        for s in f["schemes"]:
            got += [(x["buy_date"], x["sell_date"], x["cost_paise"], x["proceeds_paise"])
                    for x in tax_year.fifo(s["transactions"])]
    want = [(x["buy_date"], x["sell_date"], x["cost_paise"], x["proceeds_paise"]) for x in a["lots"]
            if x["source"] == "cas"]
    assert sorted(got) == sorted(want)
    classes = {s["name"]: s["asset_class"] for f in parsed["folios"] for s in f["schemes"]}
    assert set(classes.values()) == {"equity_mf", "specified_mf"}


def test_broker_pnl_read_back(year):
    tax, a = year
    out = extract_tax_pnl(str(tax / "broker_pnl.xlsx"), CFG, chat=fake(ZERODHA))
    want = sorted((x["buy_date"], x["sell_date"], x["cost_paise"], x["proceeds_paise"], x["fmv_2018_paise"])
                  for x in a["lots"] if x["source"] == "broker_pnl")
    got = sorted((x["buy_date"], x["sell_date"], x["cost_paise"], x["proceeds_paise"], x["fmv_2018_paise"])
                 for x in out["lots"])
    assert got == want and all(c["ok"] for c in out["checks"])
    assert out["totals"]["speculative_paise"] == 0


def test_form16_read_back(year):
    tax, a = year
    out = extract_form16(str(tax / "form16.pdf"), CFG, chat=fake(printed_answer(SAMPLES["new_regime"])))
    assert out["part_b"]["gross_salary_paise"] == a["inputs"]["salary_gross_paise"]["value"]
    assert out["part_a"]["tds_total_paise"] == a["inputs"]["tds_paise"]["value"]
    assert out["regime"] == a["regime"] and not out["needs_review"]
