"""Checks that the synthetic generator's own output is consistent, so evals built on it can trust it."""

import csv
import json
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).parent


@pytest.fixture(scope="module")
def out(tmp_path_factory):
    d = tmp_path_factory.mktemp("synth")
    subprocess.run([sys.executable, str(HERE / "generate.py"), "--seed", "11", "--out", str(d)], check=True)
    return d


def truth(out):
    return [json.loads(line) for line in (out / "truth.jsonl").read_text(encoding="utf-8").splitlines()]


def test_balances_chain_on_every_row(out):
    accounts = json.loads((out / "accounts.json").read_text())
    by_acct = {}
    for t in truth(out):
        by_acct.setdefault(t["account"], []).append(t)
    for acct, rows in by_acct.items():
        if accounts[acct]["type"] != "savings":
            continue
        bal = accounts[acct]["opening"]
        for t in rows:
            bal += t["amount_paise"]
            assert t["balance_paise"] == bal, (acct, t["txn_id"])


def test_transfers_net_to_zero(out):
    # Each self-transfer / card payment has two legs with the same ref and opposite amounts.
    legs = {}
    for t in truth(out):
        if t["is_transfer"]:
            legs.setdefault(t["ref"], []).append(t["amount_paise"])
    assert legs and all(len(v) == 2 and sum(v) == 0 for v in legs.values())


def test_overlapping_hdfc_files_union_equals_truth(out):
    st = out / "statements"
    seen = set()
    for f in sorted(st.glob("hdfc_savings_*.csv")):
        rows = list(csv.reader(f.open(encoding="utf-8")))
        hdr = rows.index(["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"])
        for r in rows[hdr + 1:]:
            seen.add((r[0], r[1], r[4], r[5], r[6]))
    assert len(seen) == sum(t["account"] == "hdfc" for t in truth(out))


def test_planted_cases_present(out):
    a = json.loads((out / "answers.json").read_text())
    assert len(a["duplicates"]) == 1 and len(a["injection_txn_ids"]) == 1
    q = {x["id"]: x for x in a["questions"]}
    assert q["q_rent_fy"]["answer_paise"] == 12 * 25_000_00
    assert q["q_80c_fy"]["answer_paise"] == 12 * 5_000_00 + 50_000_00


def test_deterministic(out, tmp_path):
    subprocess.run([sys.executable, str(HERE / "generate.py"), "--seed", "11", "--out", str(tmp_path)], check=True)
    assert (tmp_path / "truth.jsonl").read_bytes() == (out / "truth.jsonl").read_bytes()
