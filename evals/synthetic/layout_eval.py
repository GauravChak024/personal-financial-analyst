"""Layout eval: does the app read the columns of known and never-seen statements correctly?

Scores both the model's first mapping and the final one, after the balance check had its say.
Run: python -m evals.synthetic.layout_eval
"""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import httpx

from ai.errors import WorkerError
from ai.extract.extractor import extract_file
from ai.layout.infer import SAMPLE_ROWS, infer
from ai.llm import LLMConfig
from evals.lib.synthetic import ROOT, ensure_synthetic
from evals.synthetic import unseen

MEANING_FIELDS = {"date_column", "narration_column", "amount_style", "debit_column", "credit_column", "amount_column",
                  "balance_column"}

LAYOUT_GOLD = {
    "hdfc_savings_2025-04_2025-10.csv": dict(header_line=5, date_column="Date", date_format="%d/%m/%y",
        narration_column="Narration", amount_style="debit_credit_columns", debit_column="Withdrawal Amt.",
        credit_column="Deposit Amt.", amount_column=None, balance_column="Closing Balance", number_format="plain",
        multiline_narration=False),
    "sbi_savings_fy2025-26.xlsx": dict(header_line=5, date_column="Txn Date", date_format="%d %b %Y",
        narration_column="Description", amount_style="debit_credit_columns", debit_column="Debit",
        credit_column="Credit", amount_column=None, balance_column="Balance", number_format="plain",
        multiline_narration=True),
    "canara_savings_fy2025-26.csv": dict(header_line=1, date_column="Transaction Date",
        date_format="%d-%m-%Y %H:%M:%S", narration_column="Description", amount_style="debit_credit_columns",
        debit_column="Debit", credit_column="Credit", amount_column=None, balance_column="Balance",
        number_format="indian_commas", multiline_narration=False),
    "hdfc_cc_fy2025-26.csv": dict(header_line=2, date_column="Date", date_format="%d/%m/%Y",
        narration_column="Transaction Details", amount_style="amount_with_dr_cr_suffix", debit_column=None,
        credit_column=None, amount_column="Amount (in Rs.)", balance_column=None, number_format="plain",
        multiline_narration=False),
}


def fields_used(gold: dict) -> list[str]:
    """Only the fields a parser would read for this layout: amount columns depend on the amount style."""
    common = ["header_line", "date_column", "date_format", "narration_column", "amount_style", "balance_column",
              "number_format", "multiline_narration"]
    amounts = ["debit_column", "credit_column"] if gold["amount_style"] == "debit_credit_columns" else ["amount_column"]
    return common + amounts


def cases(seed: int) -> list[tuple[str, Path, dict, bool]]:
    out = ensure_synthetic(seed)
    seen = [(name, out / "statements" / name, gold, False) for name, gold in LAYOUT_GOLD.items()]
    paths = unseen.write_all(out / "unseen", seed)
    return seen + [(name, paths[name], gold, True) for name, gold in unseen.GOLD.items()]


def grade(got: dict | None, gold: dict, only: set[str] | None = None) -> tuple[int, int, dict]:
    fields = [f for f in fields_used(gold) if only is None or f in only]
    wrong = {f: ((got or {}).get(f), gold[f]) for f in fields if (got or {}).get(f) != gold[f]}
    return len(fields) - len(wrong), len(fields), wrong


def run_case(name: str, path: Path, gold: dict, cfg: LLMConfig) -> dict:
    sheet = extract_file(str(path))["sheets"][0]
    r: dict = {"case": name, "header_guess_ok": sheet["header_guess"] + 1 == gold["header_line"]}
    t0 = time.perf_counter()
    try:
        inf = infer(sheet["rows"][:SAMPLE_ROWS], sheet["header_guess"], cfg)
    except WorkerError as e:
        n = len(fields_used(gold))
        r.update(error=f"{e.code}: {e.message}", final_right=0, final_fields=n, model_right=0,
                 model_fields=len([f for f in fields_used(gold) if f in MEANING_FIELDS]), passed=False)
        return r
    final = inf.profile.model_dump()
    fr, fn, fw = grade(final, gold)
    mr, mn, mw = grade(inf.first_answer, gold, MEANING_FIELDS)
    resp = inf.response()["llm"]
    r.update(passed=not fw, final_right=fr, final_fields=fn, wrong=fw, model_right=mr, model_fields=mn,
             model_wrong=mw, notes=inf.notes, llm_calls=len(inf.replies), prompt_tokens=resp["prompt_tokens"],
             completion_tokens=resp["completion_tokens"], llm_ms=resp["ms"],
             wall_ms=round((time.perf_counter() - t0) * 1000))
    return r


def _model_name(base_url: str) -> str | None:
    """llama-server reports the GGUF it serves at /props; cloud endpoints don't."""
    try:
        props = httpx.get(base_url.rstrip("/").removesuffix("/v1") + "/props", timeout=5).json()
        return props["model_path"].replace("\\", "/").split("/")[-1].removesuffix(".gguf")
    except Exception:
        return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--base-url", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="llm")
    ap.add_argument("--api-key-env", help="environment variable holding a cloud API key (never stored)")
    ap.add_argument("--repeat", type=int, default=1)
    args = ap.parse_args()
    key = os.environ.get(args.api_key_env) if args.api_key_env else None
    cfg = LLMConfig(base_url=args.base_url, model=args.model, api_key=key)

    runs = []
    for rep in range(args.repeat):
        for name, path, gold, is_unseen in cases(args.seed):
            r = run_case(name, path, gold, cfg)
            r.update(unseen=is_unseen, run=rep + 1)
            runs.append(r)
            mark = "PASS" if r["passed"] else "FAIL"
            print(f"[{rep + 1}] {mark} {name:38s} final {r['final_right']}/{r['final_fields']}  "
                  f"model {r['model_right']}/{r['model_fields']}  {r.get('llm_ms', '-')} ms  "
                  f"{r.get('wrong') or r.get('error') or ''} {r.get('notes') or ''}")

    summary = {}
    for group, rs in (("seen layouts", [r for r in runs if not r["unseen"]]),
                      ("unseen", [r for r in runs if r["unseen"]]), ("all", runs)):
        summary[group] = {
            "files_passed": f"{sum(r['passed'] for r in rs)}/{len(rs)}",
            "final_field_accuracy": round(sum(r["final_right"] for r in rs) / sum(r["final_fields"] for r in rs), 4),
            "model_field_accuracy": round(sum(r["model_right"] for r in rs) / sum(r["model_fields"] for r in rs), 4),
            "header_guess_right": f"{sum(r['header_guess_ok'] for r in rs)}/{len(rs)}",
        }
    ok = [r for r in runs if "llm_ms" in r]
    if ok:
        summary["all"]["median_llm_ms"] = sorted(r["llm_ms"] for r in ok)[len(ok) // 2]
        summary["all"]["median_prompt_tokens"] = sorted(r["prompt_tokens"] or 0 for r in ok)[len(ok) // 2]
        summary["all"]["retries"] = sum(r["llm_calls"] - 1 for r in ok)
        summary["all"]["balance_corrections"] = sum(1 for r in ok if any("corrected" in n for n in r["notes"]))
    print(json.dumps(summary, indent=2))

    results = ROOT / "evals" / "results"
    results.mkdir(exist_ok=True)
    model = _model_name(args.base_url) or args.model
    out = results / f"layout_{model.replace('/', '_')}_{time.strftime('%Y%m%d_%H%M%S')}.json"
    out.write_text(json.dumps({"base_url": args.base_url, "model": model, "seed": args.seed,
                               "summary": summary, "runs": runs}, indent=2), encoding="utf-8")
    print(f"-> {out}")


if __name__ == "__main__":
    main()
