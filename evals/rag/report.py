"""Compares the retrieval variants and picks the default: the best one that stays inside the time budget.

Rerank time is projected to full-size passages, and the slowest case counts, because the budget is per question.
"""

from __future__ import annotations

import math
import statistics

from evals.rag import faithfulness, metrics
from evals.rag.gold import Gold

BUDGET_MS = 3000


def _answerable(rows: list[dict]) -> list[dict]:
    return [r for r in rows if isinstance(r["q"], Gold)]


def variant_quality(rows: list[dict], v, ids: dict[str, int], fixed_threshold: float | None = None) -> dict:
    ans = _answerable(rows)
    uns = [r for r in rows if not isinstance(r["q"], Gold)]
    ranks = [metrics.hit_rank(r["runs"][v.name]["results"], ids[r["q"].doc], r["q"].sections) for r in ans]
    if fixed_threshold is not None:
        nf = metrics.not_found_flags([r["runs"][v.name]["found"] for r in ans],
                                     [r["runs"][v.name]["found"] for r in uns], fixed_threshold)
        judge = "rerank score, or skipped"
    else:
        key = (lambda run: run["best_score"]) if v.reranks else (lambda run: run["signals"]["best_vector_score"])
        judge = "rerank score" if v.reranks else "top cosine"
        nf = metrics.choose_threshold([key(r["runs"][v.name]) or 0.0 for r in ans],
                                      [key(r["runs"][v.name]) or 0.0 for r in uns])
    reranked = [r["runs"][v.name]["signals"]["reranked"] for r in rows]
    return {"hit@1": metrics.hit_at(ranks, 1), "hit@5": metrics.hit_at(ranks, 5), "mrr": metrics.mrr(ranks),
            "misses@1": [r["q"].id for r, k in zip(ans, ranks) if k != 1], "not_found": nf.__dict__,
            "judge": judge, "reranked_share": sum(reranked) / len(reranked)}


def variant_latency(v, sample: list[dict] | None, bench: list[dict]) -> dict:
    """Corpus timings (median of the sample) and the projected time on full-size passages."""
    out: dict = {}
    if sample:
        out["rerank_ms"] = round(statistics.median(t["rerank"] for t in sample))
        out["total_ms"] = round(statistics.median(t["total"] for t in sample))
        out["other_ms"] = round(statistics.median(t["total"] - t["rerank"] for t in sample))
    if v.reranks:
        share = statistics.mean(1.0 if t["reranked"] else 0.0 for t in sample) if sample else 1.0
        full = full_rerank_ms(v.rerank_top, v.tokens, bench)
        out["full_rerank_ms"] = round(full * share)  # average over questions
        out["full_total_ms"] = out["full_rerank_ms"] + out.get("other_ms", 150)
        out["full_worst_ms"] = round(full) + out.get("other_ms", 150)
    else:
        out["full_rerank_ms"] = 0
        out["full_total_ms"] = out["full_worst_ms"] = out.get("total_ms", 150)
    return out


def full_rerank_ms(n: int, tokens: int, bench: list[dict]) -> float:
    exact = [b for b in bench if b["n"] == n and b["tokens"] == tokens]
    if exact:
        return float(exact[0]["ms"])
    rate = statistics.mean(b["tok_per_s"] for b in bench)
    overhead = statistics.mean(b["prompt_tokens"] / b["n"] - b["tokens"] for b in bench)
    return n * (tokens + overhead) / rate * 1000


def _rank_key(x: dict) -> tuple:
    return (round(x["mrr"], 3), round(x["hit@1"], 3), round(x["not_found"]["balanced_accuracy"], 3),
            -x["latency"]["full_total_ms"])


def choose_default(variants: dict[str, dict]) -> dict:
    fits = [k for k, x in variants.items() if x["latency"]["full_worst_ms"] <= BUDGET_MS]
    if fits:
        name = max(fits, key=lambda k: _rank_key(variants[k]))
    else:
        name = min(variants, key=lambda k: variants[k]["latency"]["full_worst_ms"])
    best = max(variants, key=lambda k: _rank_key(variants[k]))
    chosen, top = variants[name], variants[best]
    return {"name": name, "within_budget": bool(fits), "best_overall": best,
            "gain_of_best": {"hit@1": round(top["hit@1"] - chosen["hit@1"], 3),
                             "mrr": round(top["mrr"] - chosen["mrr"], 3),
                             "not_found_ba": round(top["not_found"]["balanced_accuracy"]
                                                   - chosen["not_found"]["balanced_accuracy"], 3),
                             "extra_worst_ms": top["latency"]["full_worst_ms"] - chosen["latency"]["full_worst_ms"]}}


def skip_cosine(rows: list[dict], v) -> float:
    agree_u = [r["runs"][v.name]["signals"]["best_vector_score"] for r in rows
               if not isinstance(r["q"], Gold) and r["runs"][v.name]["signals"]["retrievers_agree"]]
    if not agree_u:
        agree_a = [r["runs"][v.name]["signals"]["best_vector_score"] for r in _answerable(rows)
                   if r["runs"][v.name]["signals"]["retrievers_agree"]]
        return math.floor(min(agree_a) * 100) / 100 if agree_a else 1.0
    return math.ceil((max(agree_u) + 0.005) * 100) / 100


def page_accuracy(rows: list[dict], ids, pages, name: str) -> dict:
    ok = total = 0
    for r in _answerable(rows):
        q = r["q"]
        if not pages.get(q.doc):
            continue
        rank = metrics.hit_rank(r["runs"][name]["results"], ids[q.doc], q.sections)
        if rank is None:
            continue
        hit = r["runs"][name]["results"][rank - 1]
        expected = next(p for h, p in pages[q.doc].items() if h.startswith(hit["section_path"].split(" > ")[-1]))
        total += 1
        ok += hit["page"] == expected
    return {"correct": ok, "of": total}


def stage_latency(timings: list[dict]) -> dict:
    stages = [k for k in timings[0] if k not in ("first_pass", "reranked")]
    return {s: {"median": round(statistics.median(t[s] for t in timings), 1),
                "p90": round(metrics.percentile([t[s] for t in timings], 0.9), 1)} for s in stages}


def answers(rows: list[dict], ids: dict[str, int], name: str) -> dict:
    """The model's answers where the variant's run said found (its own threshold, or a skipped rerank)."""
    faithful = facts_ok = cite_ok = refused = abstained = n_a = n_u = 0
    llm_ms: list[float] = []
    failures: list[str] = []
    for r in rows:
        q, run = r["q"], r["runs"][name]
        found = run["found"]
        if isinstance(q, Gold):
            n_a += 1
            if not found:
                refused += 1
                failures.append(f"{q.id}: refused (best {run['best_score']})")
                continue
            a = faithfulness.answer(q.question, run["results"])
            llm_ms.append(a["ms"] or 0)
            f = a.get("found") and faithfulness.facts_present(a.get("answer", ""), q.facts)
            c = faithfulness.cited(run["results"], int(a.get("source") or 0), ids[q.doc], q.sections)
            facts_ok += bool(f)
            cite_ok += bool(c)
            faithful += bool(f and c)
            if not (f and c):
                failures.append(f"{q.id}: facts={bool(f)} cite={bool(c)} answer={a.get('answer', '')[:140]!r}")
        else:
            n_u += 1
            if not found:
                abstained += 1
                continue
            a = faithfulness.answer(q.question, run["results"])
            llm_ms.append(a["ms"] or 0)
            abstained += not a.get("found")
            if a.get("found"):
                failures.append(f"{q.id}: answered an unanswerable question: {a.get('answer', '')[:140]!r}")
    return {"faithful": faithful / n_a, "facts": facts_ok / n_a, "citation": cite_ok / n_a, "refused": refused / n_a,
            "abstained": abstained / n_u, "llm_ms_median": statistics.median(llm_ms) if llm_ms else None,
            "failures": failures}


def markdown(s: dict) -> str:
    pct = lambda x: f"{100 * x:.0f}%"  # noqa: E731
    lines = ["| Variant | hit@1 | hit@5 | MRR | not-found judge @ threshold | NF precision | NF recall | false refusals |"
             " reranked | rerank ms (corpus) | total ms full-size: average | worst |",
             "|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for name, v in s["variants"].items():
        nf, lat = v["not_found"], v["latency"]
        lines.append(f"| {name} | {pct(v['hit@1'])} | {pct(v['hit@5'])} | {v['mrr']:.3f} | {v['judge']} @ "
                     f"{nf['threshold']} | {pct(nf['precision'])} | {pct(nf['recall'])} | "
                     f"{pct(nf['false_refusals'])} | {pct(v['reranked_share'])} | {lat.get('rerank_ms', '—')} | "
                     f"{lat['full_total_ms']} | {lat['full_worst_ms']} |")
    lines += ["", "| Reranker benchmark (full-size passages) | prompt tokens | ms | tok/s |", "|---|---|---|---|"]
    lines += [f"| {b['n']} × {b['tokens']} tokens | {b['prompt_tokens']} | {b['ms']} | {b['tok_per_s']} |"
              for b in s["bench"]]
    d = s["default"]
    lines += ["", f"Default (worst case within {BUDGET_MS} ms on full-size passages): **{d['name']}** (within budget: "
              f"{d['within_budget']}). Best overall: {d['best_overall']}; its gain over the default: hit@1 "
              f"{d['gain_of_best']['hit@1']:+.3f}, MRR {d['gain_of_best']['mrr']:+.3f}, not-found balanced accuracy "
              f"{d['gain_of_best']['not_found_ba']:+.3f}, at +{d['gain_of_best']['extra_worst_ms']} ms worst case.",
              f"Skip cosine for the ambiguous switch: {s['skip_rerank_cosine']}.",
              f"Page accuracy (PDF hits, default): {s['page_accuracy']['correct']}/{s['page_accuracy']['of']}.",
              "", "| Stage (default) | median ms | p90 ms |", "|---|---|---|"]
    lines += [f"| {k} | {v['median']} | {v['p90']} |" for k, v in s["latency_stages"].items()]
    w = s["rewrite"]
    lines += ["", f"Rewrite on the {w['refused']} refused questions: answerable recovered "
              f"{w['answerable_recovered']}/{w['answerable_refused']}, unanswerable let through "
              f"{w['unanswerable_let_through']}/{w['unanswerable_refused']}, median {w['ms_median']} ms."]
    lines += [f"- {x['id']}: \"{x['rewritten']}\" → best {x['best']}, found {x['found']}" for x in w["rows"]]
    lines += ["", "Ingestion: " + "; ".join(f"{d['key']} {d['chunks']} chunks {d['ms']} ms" for d in s["ingest"])]
    if "answers" in s:
        a = s["answers"]
        lines += ["", f"Answers: faithful {pct(a['faithful'])} (facts {pct(a['facts'])}, citation "
                  f"{pct(a['citation'])}, refused {pct(a['refused'])}); unanswerable abstained {pct(a['abstained'])};"
                  f" LLM median {a['llm_ms_median']} ms."]
        lines += [f"- {f}" for f in a["failures"]]
    return "\n".join(lines)
