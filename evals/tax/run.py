"""Tax document eval: Form 16s, broker P&Ls and a mutual-fund statement read by the app, compared field by field.

The sum checks must fail on the planted mistakes and nowhere else. Run: python -m evals.tax.run
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
import time
from pathlib import Path

from ai.invest.cas import extract_cas
from ai.invest.form16 import read_fields
from ai.invest.form16_checks import run as run_checks
from ai.invest.form16_text import mask, read_text
from ai.invest.money import paise
from ai.invest.tax_pnl import extract_tax_pnl
from ai.llm import LLMConfig, chat_json
from evals.lib.synthetic import ROOT
from evals.synthetic.cas_sample import sample_cas
from evals.synthetic.cas_writer import write_cas
from evals.synthetic.form16_samples import SAMPLES, failing_checks, printed_answer
from evals.synthetic.form16_writer import write_form16
from evals.synthetic.pnl_sample import LOTS
from evals.synthetic.pnl_writer import write_groww_like, write_zerodha_like

RESULTS = ROOT / "evals" / "results"


def same(got, want) -> bool:
    if want is None:
        return got in (None, 0)
    if isinstance(want, list):
        return isinstance(got, list) and len(got) == len(want) and all(
            all(same(g.get(k), w[k]) for k in w) for g, w in zip(got, want))
    try:
        return got is not None and abs(float(got) - float(want)) < 0.005
    except (TypeError, ValueError):
        return got == want


def form16_eval(d: Path, cfg: LLMConfig) -> dict:
    rows = []
    for name, f in SAMPLES.items():
        path = d / f"form16_{name}.pdf"
        write_form16(path, f)
        t0 = time.perf_counter()
        answer, replies = read_fields(mask(read_text(path)), cfg, chat_json)
        wall = time.perf_counter() - t0
        gold = printed_answer(f)
        wrong = [k for k, v in gold.items() if not same(answer.get(k), v)]
        failed = {c["name"] for c in run_checks(answer) if not c["ok"]}
        rows.append({"sample": name, "fields": len(gold), "wrong": wrong, "checks_as_planted": failed == failing_checks(f),
                     "failed_checks": sorted(failed), "wall_s": round(wall, 1), "llm_ms": sum(r.ms for r in replies),
                     "prompt_tokens": sum(r.prompt_tokens or 0 for r in replies),
                     "completion_tokens": sum(r.completion_tokens or 0 for r in replies),
                     "wrong_values": {k: [answer.get(k), gold[k]] for k in wrong}})
        print(f"form16 {name:16} {len(gold) - len(wrong)}/{len(gold)} fields, checks as planted: "
              f"{rows[-1]['checks_as_planted']}, {wall:.1f} s {('WRONG ' + str(wrong)) if wrong else ''}", flush=True)
    total = sum(r["fields"] for r in rows)
    return {"field_accuracy": round(1 - sum(len(r["wrong"]) for r in rows) / total, 4), "fields": total,
            "samples": len(rows), "checks_as_planted": sum(r["checks_as_planted"] for r in rows), "rows": rows}


def pnl_eval(d: Path, cfg: LLMConfig) -> dict:
    rows = []
    want = sorted((x.buy_date.isoformat(), x.sell_date.isoformat(), float(x.quantity), paise(x.buy_value),
                   paise(x.sell_value), paise(x.profit)) for x in LOTS)
    for name, writer in (("zerodha_like", write_zerodha_like), ("groww_like", write_groww_like)):
        path = d / f"{name}.xlsx"
        writer(path)
        t0 = time.perf_counter()
        try:
            out = extract_tax_pnl(str(path), cfg)
            got = sorted((x["buy_date"], x["sell_date"], x["units"], x["cost_paise"], x["proceeds_paise"],
                          x["gain_paise"]) for x in out["lots"])
            ok, checks, err = got == want, all(c["ok"] for c in out["checks"]), None
            llm = out["llm"]
        except Exception as e:  # noqa: BLE001 — record and continue
            ok, checks, err, llm = False, False, f"{type(e).__name__}: {e}", {}
        wall = time.perf_counter() - t0
        rows.append({"file": name, "lots_exact": ok, "checks_ok": checks, "error": err, "wall_s": round(wall, 1),
                     "llm": llm})
        print(f"pnl {name:13} lots exact: {ok}, checks ok: {checks}, {wall:.1f} s {err or ''}", flush=True)
    return {"files": len(rows), "lots_exact": sum(r["lots_exact"] for r in rows), "rows": rows}


def cas_eval(d: Path) -> dict:
    path = d / "cas.pdf"
    spec = sample_cas()
    write_cas(path, spec)
    t0 = time.perf_counter()
    out = extract_cas(str(path))
    wall = time.perf_counter() - t0
    by_isin = {s["isin"]: s for f in out["folios"] for s in f["schemes"]}
    exact = all(by_isin[s.isin]["valuation_paise"] == paise(s.value) and
                by_isin[s.isin]["close_units"] == float(s.close_units) and
                len(by_isin[s.isin]["transactions"]) == len(s.transactions) for s in spec.schemes)
    print(f"cas schemes exact: {exact}, checks ok: {all(c['ok'] for c in out['checks'])}, {wall:.2f} s", flush=True)
    return {"exact": exact, "checks_ok": all(c["ok"] for c in out["checks"]), "transactions": out["totals"]["transactions"],
            "wall_s": round(wall, 2)}


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    ap = argparse.ArgumentParser(description="Tax document extraction eval (synthetic files, live model)")
    ap.add_argument("--base-url", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="llm")
    args = ap.parse_args()
    cfg = LLMConfig(base_url=args.base_url, model=args.model)
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="pfa-tax-eval-") as tmp:
        d = Path(tmp)
        out = {"cas": cas_eval(d), "pnl": pnl_eval(d, cfg), "form16": form16_eval(d, cfg), "model": args.model}
    out["wall_s"] = round(time.perf_counter() - t0, 1)
    f = out["form16"]
    print(json.dumps({"form16_field_accuracy": f["field_accuracy"], "form16_fields": f["fields"],
                      "form16_checks_as_planted": f"{f['checks_as_planted']}/{f['samples']}",
                      "pnl_lots_exact": f"{out['pnl']['lots_exact']}/{out['pnl']['files']}", "cas_exact": out["cas"]["exact"],
                      "wall_s": out["wall_s"]}))
    RESULTS.mkdir(exist_ok=True)
    path = RESULTS / f"tax_{time.strftime('%Y%m%d_%H%M%S')}.json"
    path.write_text(json.dumps(out, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    print(f"-> {path}")


if __name__ == "__main__":
    main()
