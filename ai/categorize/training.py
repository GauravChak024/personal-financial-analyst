"""POST /train: rebuilds the examples and trains a new model, which replaces the old one only if it scores better.

The newest month is the test, never a random split: that would leak its merchants into training.
"""

from __future__ import annotations

import time

from ai import embeddings
from ai.categorize import calibration, examples, model, store
from ai.categorize.schemas import TrainRequest

MIN_TRAIN = 20  # labels before the test month


def train(req: TrainRequest, embedder: embeddings.Embedder | None = None) -> dict:
    known = {c.id for c in req.categories}
    labels = [t for t in req.labels if t.category_id in known]  # labels on deleted categories don't train
    t0 = time.perf_counter()
    indexed = examples.rebuild(labels, embedder)
    index_ms = round((time.perf_counter() - t0) * 1000)
    with store.LOCK:
        active_version = store.active_version()
        active = model.load(active_version)
        out = {"examples_indexed": indexed, "candidate": None, "active": _summary(active), "promoted": False,
               "timings_ms": {"index": index_ms}}
        if len(labels) < req.min_labels:
            out["reason"] = (f"{len(labels)} labels; the first model needs {req.min_labels} "
                             f"({req.min_labels - len(labels)} more)")
            return out
        test_month = max(t.date for t in labels).strftime("%Y-%m")
        train_set = [t for t in labels if t.date.strftime("%Y-%m") < test_month]
        test_set = [t for t in labels if t.date.strftime("%Y-%m") == test_month]
        if len(train_set) < MIN_TRAIN or len({t.category_id for t in train_set}) < 2:
            out["reason"] = f"too few labels before {test_month} to train and still test on {test_month}"
            return out

        t1 = time.perf_counter()
        cand = model.fit(train_set)
        cand.meta["calibration"] = calibration.fit(cand, train_set)
        y_true = [t.category_id for t in test_set]
        preds = model.predict(cand, test_set)
        metrics = model.score(y_true, [p.category_id for p in preds])
        familiar = [(p.probability, p.category_id == y) for p, y in zip(preds, y_true) if p.familiar]
        metrics.update(n_train=len(train_set), n_test=len(test_set), test_month=test_month,
                       suggested_threshold=calibration.suggest_threshold([c for c, _ in familiar],
                                                                         [r for _, r in familiar]))
        cand.meta.update(metrics=metrics, trained_at=time.strftime("%Y-%m-%dT%H:%M:%S"),
                         train_until=max(t.date for t in train_set).isoformat())
        train_ms = round((time.perf_counter() - t1) * 1000)

        version = store.next_version()
        model.save(cand, version)
        out["candidate"] = {"version": version, "metrics": metrics}
        out["timings_ms"]["train"] = train_ms

        if active is None:
            store.set_active(version)
            out.update(promoted=True, active=_summary(cand, version),
                       reason=f"first model: macro-F1 {metrics['macro_f1']:.2f} on {test_month}")
            return out
        active_f1 = model.score(y_true, [p.category_id for p in model.predict(active, test_set)])["macro_f1"]
        if metrics["macro_f1"] > active_f1:
            store.set_active(version)
            out.update(promoted=True, active=_summary(cand, version),
                       reason=f"macro-F1 {metrics['macro_f1']:.2f} > {active_f1:.2f} ({active_version}) on {test_month}")
        else:
            out["reason"] = (f"kept {active_version}: macro-F1 {metrics['macro_f1']:.2f} <= {active_f1:.2f} "
                             f"on {test_month}")
        return out



def _summary(m: model.Model | None, version: str | None = None) -> dict | None:
    if m is None:
        return None
    return {"version": version or m.meta.get("version"), "metrics": m.meta.get("metrics")}
