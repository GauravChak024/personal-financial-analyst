"""The trained categoriser, its examples and its promotion rule, without a network."""

from __future__ import annotations

import hashlib
import json
from datetime import date

import numpy as np
import pytest

from ai.categorize import calibration, examples, features, model, store, training
from ai.categorize.schemas import Category, Label, TrainRequest, Txn
from evals.lib.synthetic import CATEGORIES

CATS = [Category(id=i + 1, name=n) for i, n in enumerate(CATEGORIES)]
CAT_ID = {c.name: c.id for c in CATS}


def fake_embed(texts: list[str]) -> np.ndarray:
    out = np.zeros((len(texts), 64), dtype=np.float32)
    for r, t in enumerate(texts):
        for w in t.upper().replace("|", " ").split():
            out[r, int(hashlib.md5(w.encode()).hexdigest(), 16) % 64] += 1
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)


def synthetic_labels(statements) -> list[Label]:
    truth = [json.loads(x) for x in (statements.parent / "truth.jsonl").read_text(encoding="utf-8").splitlines()]
    return [Label(id=i, date=date.fromisoformat(t["when"][:10]), narration=t["narration"],
                  amount_paise=t["amount_paise"], channel=t["channel"], counterparty=t["counterparty"],
                  account_type="credit_card" if t["account"] == "hdfc_cc" else "savings",
                  category_id=CAT_ID[t["category"]])
            for i, t in enumerate(truth) if not t["is_transfer"]]


@pytest.fixture(autouse=True)
def categoriser_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("PFA_CATEGORISER_DIR", str(tmp_path / "categoriser"))


def test_features_are_stateless_and_fold_digits():
    t = Txn(id=1, date=date(2025, 4, 4), narration="UPI/DR/500007/SWIGGY/YESB/swiggy@ybl", amount_paise=-17800,
            channel="UPI", counterparty="SWIGGY", upi_handle="swiggy@ybl")
    assert features.clean_narration(t.narration) == "UPI DR 0 SWIGGY YESB SWIGGY@YBL"
    toks = features.tokens(t)
    assert {"w=SWIGGY", "ch=UPI", "vpa_bank=ybl", "sign=out", "weekday=4", "month_part=start"} <= set(toks)
    a, b = features.matrix([t]), features.matrix([t.model_copy(update={"narration": "UPI/DR/999/SWIGGY/YESB/swiggy@ybl"})])
    assert np.array_equal(a.toarray(), b.toarray())  # a different reference number gives the same vector


def test_example_index_finds_the_same_merchant_and_never_itself(statements):
    labels = synthetic_labels(statements)[:80]
    assert examples.rebuild(labels, fake_embed) == 80 == examples.count()
    query = labels[10]
    hits = examples.nearest([query], k=5, embedder=fake_embed)[0]
    assert len(hits) == 5 and all(e.id != query.id for e, _ in hits)
    assert hits[0][0].category_id == query.category_id
    assert examples.rebuild([], fake_embed) == 0 and examples.nearest([query], embedder=fake_embed) == [[]]


def test_examples_with_the_same_payee_come_first(statements):
    labels = synthetic_labels(statements)
    examples.rebuild(labels, fake_embed)
    instamart = next(t for t in labels if t.counterparty == "SWIGGY INSTAMART")
    query = Txn(**instamart.model_dump(exclude={"category_id", "labelled_at"})).model_copy(update={"id": -1})
    hits = examples.nearest([query], k=5, embedder=fake_embed)[0]
    assert all(e.merchant == features.merchant_key(query) for e, _ in hits)
    assert {e.category_id for e, _ in hits} == {CAT_ID["Groceries"]}


def test_too_few_labels_gives_no_candidate_but_indexes_them(statements):
    labels = synthetic_labels(statements)[:50]
    r = training.train(TrainRequest(labels=labels, categories=CATS), fake_embed)
    assert r["candidate"] is None and r["examples_indexed"] == 50 and r["promoted"] is False
    assert "150 more" in r["reason"]


def test_first_model_is_promoted_with_a_time_based_split(statements):
    labels = synthetic_labels(statements)
    r = training.train(TrainRequest(labels=labels, categories=CATS), fake_embed)
    m = r["candidate"]["metrics"]
    assert r["promoted"] and r["active"]["version"] == r["candidate"]["version"] == "v1"
    assert m["test_month"] == "2026-03" and m["n_test"] == sum(t.date >= date(2026, 3, 1) for t in labels)
    assert m["n_train"] + m["n_test"] == len(labels)
    assert set(m) >= {"accuracy", "macro_f1", "per_category"} and m["macro_f1"] > 0.9
    assert store.active_version() == "v1"
    assert (store.versions_dir() / "v1" / "model.ubj").exists()


def test_gate_keeps_the_active_model_unless_the_candidate_is_better(statements):
    labels = synthetic_labels(statements)
    training.train(TrainRequest(labels=labels, categories=CATS), fake_embed)
    again = training.train(TrainRequest(labels=labels, categories=CATS), fake_embed)
    assert again["candidate"]["version"] == "v2" and not again["promoted"]
    assert again["active"]["version"] == "v1" and again["reason"].startswith("kept v1")
    # a candidate trained on scrambled labels scores worse on the same month and is not promoted
    rng = np.random.default_rng(0)
    ids = [c.id for c in CATS]
    noisy = [t.model_copy(update={"category_id": int(rng.choice(ids))}) if t.date < date(2026, 3, 1) else t
             for t in labels]
    worse = training.train(TrainRequest(labels=noisy, categories=CATS), fake_embed)
    assert not worse["promoted"] and store.active_version() == "v1"


def test_labels_on_unknown_categories_are_ignored(statements):
    labels = synthetic_labels(statements)[:30]
    r = training.train(TrainRequest(labels=labels, categories=[CATS[0]], min_labels=1), fake_embed)
    assert r["examples_indexed"] == sum(t.category_id == CATS[0].id for t in labels)


def test_saved_model_round_trips_and_predicts(statements):
    labels = synthetic_labels(statements)
    training.train(TrainRequest(labels=labels, categories=CATS), fake_embed)
    m = model.load("v1")
    assert m is not None and m.meta["features_version"] == features.FEATURES_VERSION
    preds = model.predict(m, labels[-10:])
    assert [p.category_id for p in preds] == [t.category_id for t in labels[-10:]]
    assert all(0 < p.probability <= 1 for p in preds)
    assert model.load("v9") is None and model.load(None) is None


def test_calibration_rescales_without_changing_the_winner(statements):
    labels = synthetic_labels(statements)
    cand = model.fit(labels)
    cal = calibration.fit(cand, labels)
    assert cal and cal["method"] == "temperature" and cal["nll_after"] <= cal["nll_before"]
    raw = model.raw_probabilities(cand, labels[:20])
    cooled = calibration.apply({"T": 2.0}, raw)
    assert (cooled.argmax(axis=1) == raw.argmax(axis=1)).all()
    assert np.allclose(cooled.sum(axis=1), 1) and cooled.max() < raw.max()
    assert calibration.fit(cand, labels[:30]) is None  # too few labels to calibrate


def test_threshold_suggestion():
    conf = [0.99, 0.97, 0.95, 0.9, 0.8, 0.6]
    right = [True, True, True, True, False, False]
    s = calibration.suggest_threshold(conf, right, target=0.95)
    assert s["threshold"] == 0.81 and s["accepted_share"] == round(4 / 6, 3) and s["accepted_accuracy"] == 1.0
    assert calibration.suggest_threshold([0.6], [False])["threshold"] is None


def test_train_reports_a_suggested_threshold(statements):
    r = training.train(TrainRequest(labels=synthetic_labels(statements), categories=CATS), fake_embed)
    st = r["candidate"]["metrics"]["suggested_threshold"]
    assert st["target"] == 0.95 and st["n"] > 0 and st["threshold"] is not None
