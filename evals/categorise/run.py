"""Categorisation eval with the real local model.

  a  cold start: the LLM alone, no fixes to learn from
  b  a year of monthly reviews: categorise, correct, retrain
  c  one held-out month: XGBoost, LLM with and without examples, and the cascade, on known and unseen merchants
  d  calibration: how far XGBoost's confidence can be trusted

Works in scratch folders, never in data/categoriser. Run: python -m evals.categorise.run [--sections a,b,c]
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import statistics
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from ai.categorize import cascade, calibration, examples, llm_stage, model, training
from ai.categorize.schemas import CategorizeRequest, TrainRequest
from ai.llm import LLMConfig
from evals.categorise.data import CATEGORIES, CAT_NAME, Row, with_novel_merchants, year
from evals.lib.synthetic import ROOT

RESULTS = ROOT / "evals" / "results"
CACHE = RESULTS / "categorise_embed_cache.sqlite"
TEST_MONTH = "2026-03"
BANDS = [(0.85, 1.01, "≥0.85"), (0.7, 0.85, "0.70–0.85"), (0.0, 0.7, "<0.70")]


@contextmanager
def scratch_store():
    d = Path(tempfile.mkdtemp(prefix="pfa-cat-eval-"))
    if CACHE.exists():
        shutil.copy(CACHE, d / "embed_cache.sqlite")
    old = os.environ.get("PFA_CATEGORISER_DIR")
    os.environ["PFA_CATEGORISER_DIR"] = str(d)
    try:
        yield d
    finally:
        if (d / "embed_cache.sqlite").exists():
            RESULTS.mkdir(exist_ok=True)
            shutil.copy(d / "embed_cache.sqlite", CACHE)
        if old is None:
            os.environ.pop("PFA_CATEGORISER_DIR", None)
        else:
            os.environ["PFA_CATEGORISER_DIR"] = old
        shutil.rmtree(d, ignore_errors=True)


def grade(golds: list[int], preds: list[int | None], confs: list[float | None] | None = None) -> dict:
    s = model.score(golds, [p if p is not None else -1 for p in preds])
    out = {"n": len(golds), "accuracy": s["accuracy"], "macro_f1": s["macro_f1"],
           "answered": sum(p is not None for p in preds)}
    if confs is not None:
        out["bands"] = bands(golds, preds, confs)
    return out


def bands(golds, preds, confs) -> dict:
    out = {}
    for lo, hi, name in BANDS:
        idx = [i for i, c in enumerate(confs) if c is not None and lo <= c < hi]
        if idx:
            out[name] = {"n": len(idx), "accuracy": round(sum(preds[i] == golds[i] for i in idx) / len(idx), 4)}
    return out


def errors(rows: list[Row], preds: list[int | None], limit: int = 8) -> list[str]:
    return [f"{r.txn.narration[:60]} → {CAT_NAME.get(p, 'none') if p else 'none'} (gold {CAT_NAME[r.gold]})"
            for r, p in zip(rows, preds) if p != r.gold][:limit]


def usage_dict(u: llm_stage.Usage, n: int) -> dict:
    return {"calls": u.calls, "ms": u.ms, "ms_per_call": round(u.ms / u.calls) if u.calls else None,
            "ms_per_txn": round(u.ms / n) if n else None, "prompt_tokens": u.prompt_tokens,
            "completion_tokens": u.completion_tokens}


# ── a) cold start ────────────────────────────────────────────────────────────
def cold_start(rows: list[Row], cfg: LLMConfig) -> dict:
    t0 = time.perf_counter()
    with scratch_store():
        r = cascade.categorize(CategorizeRequest(transactions=[x.txn for x in rows], categories=CATEGORIES, llm=cfg))
    res = r["results"]
    preds = [x["category_id"] for x in res]
    out = grade([x.gold for x in rows], preds, [x["confidence"] for x in res])
    out.update(llm=r["llm"], wall_s=round(time.perf_counter() - t0, 1), errors=errors(rows, preds))
    out["llm"]["ms_per_call"] = round(r["llm"]["ms"] / max(r["llm"]["calls"], 1))
    return out


# ── b) simulated review ──────────────────────────────────────────────────────
def simulated_review(rows: list[Row], cfg: LLMConfig) -> dict:
    t0 = time.perf_counter()
    months = sorted({r.month for r in rows})
    per_month, labels = [], []
    golds_all, preds_all, confs_all, src_all = [], [], [], []
    with scratch_store():
        for m in months:
            batch = [r for r in rows if r.month == m]
            t1 = time.perf_counter()
            r = cascade.categorize(CategorizeRequest(transactions=[x.txn for x in batch], categories=CATEGORIES,
                                                     llm=cfg))
            cat_s = time.perf_counter() - t1
            res = r["results"]
            preds = [x["category_id"] for x in res]
            g = grade([x.gold for x in batch], preds)
            llm_n = sum(x["source"] == "llm" for x in res)
            labels += [x.label() for x in batch]
            t2 = time.perf_counter()
            tr = training.train(TrainRequest(labels=labels, categories=CATEGORIES))
            per_month.append({"month": m, **g, "model_version": r["model_version"],
                              "by_model": sum(x["source"] == "model" for x in res), "by_llm": llm_n,
                              "llm_rate": round(llm_n / len(batch), 3), "llm_calls": r["llm"]["calls"],
                              "categorise_s": round(cat_s, 1), "labels_after": len(labels),
                              "train_s": round(time.perf_counter() - t2, 2), "promoted": tr["promoted"],
                              "train_reason": tr["reason"], "errors": errors(batch, preds, 4)})
            golds_all += [x.gold for x in batch]
            preds_all += preds
            confs_all += [x["confidence"] for x in res]
            src_all += [x["source"] for x in res]
    out = {"months": per_month, "overall": grade(golds_all, preds_all),
           "llm_rate": round(src_all.count("llm") / len(src_all), 3), "wall_s": round(time.perf_counter() - t0, 1)}
    out["bands_by_source"] = {s: bands([g for g, x in zip(golds_all, src_all) if x == s],
                                       [p for p, x in zip(preds_all, src_all) if x == s],
                                       [c for c, x in zip(confs_all, src_all) if x == s]) for s in ("model", "llm")}
    return out


# ── c) same held-out month ───────────────────────────────────────────────────
def heldout(rows: list[Row], cfg: LLMConfig) -> dict:
    t0 = time.perf_counter()
    train_rows = [r for r in rows if r.month < TEST_MONTH]
    test_sets = {"real merchants": [r for r in rows if r.month == TEST_MONTH]}
    test_sets["unseen merchants"] = with_novel_merchants(test_sets["real merchants"])
    out: dict = {"n_train": len(train_rows)}
    with scratch_store():
        labels = [r.label() for r in train_rows]
        t1 = time.perf_counter()
        m = model.fit(labels)
        m.meta["calibration"] = calibration.fit(m, labels)
        out["fit_s"] = round(time.perf_counter() - t1, 2)
        t1 = time.perf_counter()
        examples.rebuild(labels)
        out["index_s"] = round(time.perf_counter() - t1, 2)
        for name, test in test_sets.items():
            golds = [r.gold for r in test]
            txns = [r.txn for r in test]
            t1 = time.perf_counter()
            xp = model.predict(m, txns)
            xgb_ms = (time.perf_counter() - t1) * 1000
            t1 = time.perf_counter()
            nb = examples.nearest(txns)
            nearest_ms = (time.perf_counter() - t1) * 1000
            with_ex, u1 = llm_stage.categorize(txns, nb, CATEGORIES, cfg)
            no_ex, u2 = llm_stage.categorize(txns, [[] for _ in txns], CATEGORIES, cfg)
            accept = [p.probability >= cascade.MODEL_HANDOFF and p.familiar for p in xp]  # as cascade.py decides
            casc = [p.category_id if ok else (a.category_id if a else None) for p, a, ok in zip(xp, with_ex, accept)]
            casc_conf = [p.probability if ok else (a.confidence if a else None) for p, a, ok in zip(xp, with_ex, accept)]
            confident = [i for i, ok in enumerate(accept) if ok]
            unguarded = [p.category_id if p.probability >= cascade.MODEL_HANDOFF else (a.category_id if a else None)
                         for p, a in zip(xp, with_ex)]
            out[name] = {
                "n": len(test),
                "xgboost": {**grade(golds, [p.category_id for p in xp], [p.probability for p in xp]),
                            "ms_total": round(xgb_ms, 1), "confident_share": round(len(confident) / len(test), 3)},
                "llm_with_examples": {**grade(golds, [a.category_id if a else None for a in with_ex],
                                              [a.confidence if a else None for a in with_ex]),
                                      **usage_dict(u1, len(test)), "nearest_ms": round(nearest_ms, 1),
                                      "errors": errors(test, [a.category_id if a else None for a in with_ex], 5)},
                "llm_no_examples": {**grade(golds, [a.category_id if a else None for a in no_ex],
                                            [a.confidence if a else None for a in no_ex]), **usage_dict(u2, len(test)),
                                    "errors": errors(test, [a.category_id if a else None for a in no_ex], 5)},
                "cascade": {**grade(golds, casc, casc_conf), "llm_rate": round(1 - len(confident) / len(test), 3)},
                "cascade_without_familiarity": {
                    **grade(golds, unguarded),
                    "llm_rate": round(sum(p.probability < cascade.MODEL_HANDOFF for p in xp) / len(test), 3)},
                "xgboost_errors": errors(test, [p.category_id for p in xp], 5),
            }
    out["wall_s"] = round(time.perf_counter() - t0, 1)
    return out


# ── d) calibration ───────────────────────────────────────────────────────────
def calibration_check(years: dict[int, list[Row]], target: float = 0.95) -> dict:
    t0 = time.perf_counter()
    raw_c, cal_c, right, temps, familiar = [], [], [], [], []
    for rows in years.values():
        labels = [r.label() for r in rows if r.month < TEST_MONTH]
        test = [r for r in rows if r.month == TEST_MONTH]
        test = test + with_novel_merchants(test)
        m = model.fit(labels)
        cal = calibration.fit(m, labels)
        temps.append(cal["T"] if cal else None)
        raw = model.raw_probabilities(m, [r.txn for r in test])
        fixed = calibration.apply(cal, raw)
        best = raw.argmax(axis=1)
        raw_c += raw.max(axis=1).tolist()
        cal_c += fixed.max(axis=1).tolist()
        right += [m.classes[int(b)] == r.gold for b, r in zip(best, test)]
        familiar += [p.familiar for p in model.predict(m, [r.txn for r in test])]
    return {"n": len(right), "accuracy": round(sum(right) / len(right), 4), "temperatures": temps,
            "ece_raw": ece(raw_c, right), "ece_calibrated": ece(cal_c, right),
            "mean_conf_raw": round(statistics.mean(raw_c), 4), "mean_conf_calibrated": round(statistics.mean(cal_c), 4),
            "threshold_raw": threshold(raw_c, right, target), "threshold_calibrated": threshold(cal_c, right, target),
            "target_accuracy": target, "familiar_share": round(sum(familiar) / len(familiar), 3),
            "accuracy_familiar": _share([r for r, f in zip(right, familiar) if f]),
            "accuracy_unfamiliar": _share([r for r, f in zip(right, familiar) if not f]),
            "threshold_calibrated_familiar_only": threshold([c for c, f in zip(cal_c, familiar) if f],
                                                            [r for r, f in zip(right, familiar) if f], target),
            "wall_s": round(time.perf_counter() - t0, 1)}


def _share(flags: list[bool]) -> float | None:
    return round(sum(flags) / len(flags), 4) if flags else None


def ece(conf: list[float], right: list[bool], bins: int = 10) -> float:
    """Expected calibration error: |accuracy − mean confidence| per confidence bin, weighted by bin size."""
    total = 0.0
    for b in range(bins):
        idx = [i for i, c in enumerate(conf) if b / bins <= c < (b + 1) / bins or (b == bins - 1 and c == 1.0)]
        if idx:
            total += len(idx) * abs(sum(right[i] for i in idx) / len(idx) - statistics.mean(conf[i] for i in idx))
    return round(total / len(conf), 4)


def threshold(conf: list[float], right: list[bool], target: float) -> dict:
    return calibration.suggest_threshold(conf, right, target)


def pooled(per_seed: dict, variant: str, method: str) -> dict:
    """Accuracy over all seeds' test rows (n-weighted)."""
    n = sum(v[variant][method]["n"] for v in per_seed.values())
    acc = sum(v[variant][method]["accuracy"] * v[variant][method]["n"] for v in per_seed.values()) / n
    f1 = statistics.mean(v[variant][method]["macro_f1"] for v in per_seed.values())
    return {"n": n, "accuracy": round(acc, 4), "mean_macro_f1": round(f1, 4)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sections", default="a,b,c,d")
    ap.add_argument("--seeds", default="7,11,13", help="seeds for section c (a and b use the first)")
    ap.add_argument("--base-url", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="llm")
    args = ap.parse_args()
    cfg = LLMConfig(base_url=args.base_url, model=args.model)
    seeds = [int(s) for s in args.seeds.split(",")]
    sections = set(args.sections.split(","))
    t0 = time.perf_counter()
    results: dict = {"seeds": seeds, "categories": len(CATEGORIES), "base_url": args.base_url}
    first = year(seeds[0])
    if "a" in sections:
        results["cold_start"] = cold_start(first, cfg)
        print("a) cold start", json.dumps({k: v for k, v in results["cold_start"].items() if k != "errors"}))
    if "b" in sections:
        results["simulated_review"] = sim = simulated_review(first, cfg)
        for m in sim["months"]:
            print(f"b) {m['month']}  n={m['n']:3d}  acc={m['accuracy']:.3f}  f1={m['macro_f1']:.3f}  "
                  f"llm={m['llm_rate']:.2f}  model={m['model_version']}  cat {m['categorise_s']}s  "
                  f"train {m['train_s']}s  {m['train_reason']}")
        print("b) overall", sim["overall"], "llm_rate", sim["llm_rate"], "wall", sim["wall_s"], "s")
    if "c" in sections:
        per_seed = {s: heldout(year(s), cfg) for s in seeds}
        results["heldout"] = per_seed
        results["heldout_pooled"] = {v: {mth: pooled(per_seed, v, mth) for mth in
                                         ("xgboost", "llm_with_examples", "llm_no_examples", "cascade",
                                          "cascade_without_familiarity")}
                                     for v in ("real merchants", "unseen merchants")}
        print("c)", json.dumps(results["heldout_pooled"], indent=1, ensure_ascii=False))
    if "d" in sections:
        results["calibration"] = calibration_check({s: year(s) for s in seeds})
        print("d)", json.dumps(results["calibration"]))
    results["wall_s"] = round(time.perf_counter() - t0, 1)
    RESULTS.mkdir(exist_ok=True)
    out = RESULTS / f"categorise_{time.strftime('%Y%m%d_%H%M%S')}.json"
    out.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"total {results['wall_s']} s -> {out}")


if __name__ == "__main__":
    main()
