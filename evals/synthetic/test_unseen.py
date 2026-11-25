"""The unseen layouts hold the same transactions as the normal ones."""

from __future__ import annotations

from evals.synthetic.unseen import GOLD, write_all


def test_every_gold_layout_is_written(tmp_path):
    paths = write_all(tmp_path, seed=11)
    assert set(paths) == set(GOLD)
    assert all(p.stat().st_size > 1000 for p in paths.values())


def test_deterministic(tmp_path):
    a = write_all(tmp_path / "a", seed=11)
    b = write_all(tmp_path / "b", seed=11)
    for name in ("u1_signed.csv", "u3_card.xls", "u4_paid_in_out.csv", "u5_ruled.pdf", "u6_borderless.pdf"):
        assert a[name].read_bytes() == b[name].read_bytes(), name


def test_gold_amount_fields_match_the_style():
    for name, g in GOLD.items():
        if g["amount_style"] == "debit_credit_columns":
            assert g["debit_column"] and g["credit_column"] and g["amount_column"] is None, name
        else:
            assert g["amount_column"] and g["debit_column"] is None and g["credit_column"] is None, name
