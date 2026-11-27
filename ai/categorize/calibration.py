"""Makes the model's confidence honest: raw XGBoost says 0.9 far too often. One fitted number rescales it (temperature
scaling), which can't overfit a few hundred labels and never changes the winning category.
"""

from __future__ import annotations

import numpy as np

FOLDS = 3
MIN_LABELS = 60
GRID = np.exp(np.linspace(np.log(0.25), np.log(8.0), 61))


def fit(candidate, labels) -> dict | None:
    """Fit T for a trained candidate from out-of-fold probabilities on its own training labels."""
    from ai.categorize import model  # late import: model imports this module

    if len(labels) < MIN_LABELS:
        return None
    ordered = sorted(labels, key=lambda t: t.date)
    blocks = np.array_split(np.arange(len(ordered)), FOLDS)
    col = {c: i for i, c in enumerate(candidate.classes)}
    probs, truth = [], []
    for block in blocks:
        held = set(block.tolist())
        rest = [t for i, t in enumerate(ordered) if i not in held]
        test = [ordered[i] for i in block if ordered[i].category_id in col]
        if not test or len({t.category_id for t in rest}) < 2:
            continue
        sub = model.fit(rest)
        p = model.raw_probabilities(sub, test)
        full = np.full((len(test), len(candidate.classes)), 1e-6)
        for j, c in enumerate(sub.classes):
            full[:, col[c]] = p[:, j]
        probs.append(full / full.sum(axis=1, keepdims=True))
        truth += [col[t.category_id] for t in test]
    if not probs:
        return None
    p = np.vstack(probs)
    y = np.array(truth)
    nll = [_nll(apply({"T": float(t)}, p), y) for t in GRID]
    best = int(np.argmin(nll))
    return {"method": "temperature", "T": round(float(GRID[best]), 4), "n": int(len(y)),
            "nll_before": round(_nll(p, y), 4), "nll_after": round(float(nll[best]), 4)}


def apply(cal: dict | None, probs: np.ndarray) -> np.ndarray:
    if not cal or not cal.get("T") or probs.size == 0:
        return probs
    z = np.log(np.clip(probs, 1e-12, 1.0)) / cal["T"]
    z -= z.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


def _nll(p: np.ndarray, y: np.ndarray) -> float:
    return float(-np.mean(np.log(np.clip(p[np.arange(len(y)), y], 1e-12, 1.0))))


def suggest_threshold(confidences: list[float], right: list[bool], target: float = 0.95) -> dict:
    """Lowest t in 0.50–0.99 such that answers with confidence ≥ t are ≥ target right, and what that accepts."""
    for t in [x / 100 for x in range(50, 100)]:
        idx = [i for i, c in enumerate(confidences) if c >= t]
        if idx and sum(right[i] for i in idx) / len(idx) >= target:
            return {"threshold": t, "target": target, "accepted_share": round(len(idx) / len(confidences), 3),
                    "accepted_accuracy": round(sum(right[i] for i in idx) / len(idx), 4), "n": len(confidences)}
    return {"threshold": None, "target": target, "accepted_share": 0.0, "accepted_accuracy": None,
            "n": len(confidences)}
