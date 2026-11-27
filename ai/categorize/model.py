"""The XGBoost classifier: fit, predict, score, save, load. Seeded, so the same labels give the same model."""

from __future__ import annotations

from collections.abc import Sequence

from dataclasses import dataclass, field

import numpy as np
from sklearn.metrics import accuracy_score, f1_score, precision_recall_fscore_support
from xgboost import XGBClassifier

from ai.categorize import features, store
from ai.categorize.schemas import Label, Txn

PARAMS = dict(n_estimators=100, max_depth=4, learning_rate=0.2, min_child_weight=1, tree_method="hist",
              objective="multi:softprob", eval_metric="mlogloss", n_jobs=8, random_state=0)


@dataclass
class Model:
    clf: XGBClassifier
    classes: list[int]  # category id per class index
    columns: list[int]  # feature columns the model was trained on
    meta: dict = field(default_factory=dict)


@dataclass
class Prediction:
    category_id: int
    probability: float
    familiar: bool  # the model has seen this merchant/payee in its training labels


def fit(labels: Sequence[Label]) -> Model:
    classes = sorted({t.category_id for t in labels})
    if len(classes) < 2:
        raise ValueError("a model needs labels in at least two categories")
    index = {c: i for i, c in enumerate(classes)}
    x = features.matrix(labels)
    columns = np.flatnonzero(x.getnnz(axis=0) > 0).tolist()
    clf = XGBClassifier(num_class=len(classes), **PARAMS)
    clf.fit(x[:, columns], np.array([index[t.category_id] for t in labels]))
    return Model(clf, classes, columns, {"features_version": features.FEATURES_VERSION,
                                         "seen_merchants": sorted({features.merchant_key(t) for t in labels})})


def raw_probabilities(model: Model, txns: Sequence[Txn]) -> np.ndarray:
    """(len(txns), len(model.classes)) uncalibrated class probabilities."""
    return np.asarray(model.clf.predict_proba(features.matrix(txns)[:, model.columns]), dtype=np.float64)


def probabilities(model: Model, txns: Sequence[Txn]) -> np.ndarray:
    """Class probabilities after calibration, if the model has one."""
    from ai.categorize import calibration  # late import: calibration builds on this module

    return calibration.apply(model.meta.get("calibration"), raw_probabilities(model, txns))


def predict(model: Model, txns: Sequence[Txn]) -> list[Prediction]:
    if not txns:
        return []
    probs = probabilities(model, txns)
    best = probs.argmax(axis=1)
    seen = model.meta.get("seen_merchants")
    known = set(seen) if seen is not None else None
    return [Prediction(model.classes[int(i)], float(probs[r, i]),
                       known is None or features.merchant_key(t) in known)
            for r, (i, t) in enumerate(zip(best, txns))]


def score(y_true: list[int], y_pred: list[int]) -> dict:
    """Accuracy, macro-F1 over the categories present in y_true, and per-category precision/recall/F1/support."""
    present = sorted(set(y_true))
    p, r, f, n = (np.asarray(x) for x in precision_recall_fscore_support(
        y_true, y_pred, labels=present, average=None, zero_division=0.0))  # type: ignore[arg-type]
    macro = f1_score(y_true, y_pred, labels=present, average="macro", zero_division=0.0)  # type: ignore[arg-type]
    return {
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "macro_f1": round(float(macro), 4),
        "per_category": {str(c): {"precision": round(float(p[i]), 4), "recall": round(float(r[i]), 4),
                                  "f1": round(float(f[i]), 4), "n": int(n[i])} for i, c in enumerate(present)},
    }


def save(model: Model, version: str) -> None:
    d = store.versions_dir() / version
    store.write_bytes(d / "model.ubj", bytes(model.clf.get_booster().save_raw("ubj")))
    store.write_json(d / "meta.json", {**model.meta, "classes": model.classes, "columns": model.columns,
                                       "version": version})


def load(version: str | None) -> Model | None:
    if not version:
        return None
    d = store.versions_dir() / version
    meta = store.read_json(d / "meta.json")
    if not meta or meta.get("features_version") != features.FEATURES_VERSION or not (d / "model.ubj").exists():
        return None
    clf = XGBClassifier()
    clf.load_model(bytearray((d / "model.ubj").read_bytes()))
    return Model(clf, meta["classes"], meta["columns"], meta)
