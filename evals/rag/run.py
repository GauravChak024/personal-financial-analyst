"""Retrieval eval: several search variants over the same 60 questions, then answers from the chosen one.

  naive, hybrid         no reranker
  rerankN@Tt            rerank the top N sections, each cut to about T tokens
  <default>+ambiguous   skip the reranker when both searches agree on a strong match

Keeps its own index under evals/results. Run: python -m evals.rag.run [--no-answers]
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import shutil
import statistics
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from evals.rag.corpus import DEFAULT_OUT, DocSpec, build
from evals.rag.gold import ANSWERABLE, UNANSWERABLE, Gold, Unanswerable

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "evals" / "results"
BENCH_SIZES = [(n, t) for n in (10, 20) for t in (128, 256, 512)]
GATED: list = []  # the "+ambiguous" variants


@dataclass(frozen=True)
class Variant:
    name: str
    mode: str  # naive | hybrid | hybrid_rerank
    rerank_top: int = 10
    tokens: int = 512  # passage cut for the reranker, in estimated tokens (4 characters each)
    rerank_when: str = "always"
    skip_rerank_cosine: float = 1.0

    @property
    def reranks(self) -> bool:
        return self.mode == "hybrid_rerank"


# Largest first: their reranker calls fill the cache the smaller variants reuse.
SWEEP = [Variant("rerank30@512t", "hybrid_rerank", 30, 512),
         *[Variant(f"rerank{n}@{t}t", "hybrid_rerank", n, t) for t in (512, 256, 128, 64) for n in (20, 10)],
         Variant("hybrid", "hybrid"), Variant("naive", "naive")]


class CachedReranker:
    """Calls the real reranker once per (question, passage); other variants reuse the scores."""

    def __init__(self) -> None:
        from ai.rag.rerank import server_rerank

        self.real = server_rerank
        self.cache: dict[tuple[str, str], float] = {}

    def __call__(self, query: str, docs: list[str]) -> list[float]:
        missing = list(dict.fromkeys(d for d in docs if (query, d) not in self.cache))
        if missing:
            for d, s in zip(missing, self.real(query, missing)):
                self.cache[(query, d)] = s
        return [self.cache[(query, d)] for d in docs]


def config(v: Variant, threshold: float | None = None):
    from ai.rag.config import settings

    base = settings()
    return dataclasses.replace(base, rerank_top=v.rerank_top, rerank_max_chars=v.tokens * 4,
                               rerank_when=v.rerank_when, skip_rerank_cosine=v.skip_rerank_cosine,
                               threshold=base.threshold if threshold is None else threshold)


def ask(q: Gold | Unanswerable, v: Variant, reranker=None, embedder=None, threshold: float | None = None,
        rewrite: bool = False) -> dict:
    from ai.rag.retrieve import retrieve
    from ai.rag.schemas import Filters, RetrieveRequest

    req = RetrieveRequest(query=q.question, filters=Filters(**q.filters), k=5, rewrite=rewrite)
    return retrieve(req, mode=v.mode, cfg=config(v, threshold), reranker=reranker,  # type: ignore[arg-type]
                    embedder=embedder)


def ingest_corpus(specs: list[DocSpec], folder: Path) -> list[dict]:
    from ai.rag.ingest import ingest
    from ai.rag.schemas import IngestRequest

    return [{"key": s.key, **ingest(IngestRequest(**s.ingest_body(folder)))} for s in specs]


def measure_latency(questions: list[Gold | Unanswerable], variants: list[Variant],
                    thresholds: dict[str, float]) -> dict[str, list[dict]]:
    """Real reranker and uncached query embeddings: timings_ms (+ whether it reranked) per variant."""
    from ai.rag.embed import server_embed_uncached

    out: dict[str, list[dict]] = {v.name: [] for v in variants}
    for q in questions:
        for v in variants:
            res = ask(q, v, embedder=server_embed_uncached, threshold=thresholds.get(v.name))
            out[v.name].append({**res["timings_ms"], "reranked": res["signals"]["reranked"]})
    return out


def rewrite_pass(rows: list[dict], ids: dict[str, int], v: Variant, threshold: float) -> dict:
    """The questions `v` refuses at `threshold`, asked again with rewrite=True (one LLM rewrite, a second search)."""
    from evals.rag.metrics import hit_rank

    out = []
    for r in rows:
        q = r["q"]
        if r["runs"][v.name]["found"] or not v.reranks:  # refused ones only (no rewrite without a reranker)
            continue
        res = ask(q, v, threshold=threshold, rewrite=True)
        hit = isinstance(q, Gold) and hit_rank(res["results"], ids[q.doc], q.sections) == 1
        out.append({"id": q.id, "answerable": isinstance(q, Gold), "found": res["found"], "hit@1": hit,
                    "rewritten": res.get("rewritten_query"), "best": res["best_score"],
                    "ms": res["timings_ms"]["total"]})
    a = [x for x in out if x["answerable"]]
    u = [x for x in out if not x["answerable"]]
    return {"refused": len(out), "answerable_recovered": sum(x["found"] and x["hit@1"] for x in a),
            "answerable_refused": len(a), "unanswerable_let_through": sum(x["found"] for x in u),
            "unanswerable_refused": len(u), "ms_median": statistics.median(x["ms"] for x in out) if out else None,
            "rows": out}


def corpus_text(specs: list[DocSpec]) -> str:
    from ai.rag.chunk import chunk_document
    from ai.rag.parse import parse_file

    return "\n\n".join(p.text for s in specs for p in chunk_document(parse_file(DEFAULT_OUT / s.file)))


def main() -> None:
    from evals.rag import bench, report

    ap = argparse.ArgumentParser()
    ap.add_argument("--no-answers", action="store_true", help="skip the LLM answer / faithfulness step")
    ap.add_argument("--latency-sample", type=int, default=12)
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]

    index_dir = RESULTS / "rag_index"
    shutil.rmtree(index_dir, ignore_errors=True)
    os.environ["PFA_RAG_DIR"] = str(index_dir)
    os.environ["PFA_CATEGORISER_DIR"] = str(RESULTS / "rag_embed")  # the shared embedding client's cache folder
    specs = build(DEFAULT_OUT)
    t0 = time.perf_counter()
    ingested = ingest_corpus(specs, DEFAULT_OUT)
    print(f"ingested {len(ingested)} documents, {sum(d['chunks'] for d in ingested)} chunks in "
          f"{time.perf_counter() - t0:.1f} s", flush=True)
    ids = {s.key: s.document_id for s in specs}
    pages = {s.key: s.section_pages for s in specs}
    questions: list[Gold | Unanswerable] = [*ANSWERABLE, *UNANSWERABLE]

    # 1. quality of every variant (cached reranker)
    reranker = CachedReranker()
    rows = [{"q": q, "runs": {v.name: ask(q, v, reranker) for v in SWEEP}} for q in questions]
    print(f"quality pass done: {len(reranker.cache)} reranker scores", flush=True)
    summary: dict = {"variants": {v.name: report.variant_quality(rows, v, ids) for v in SWEEP}}

    # 2. rerank cost: corpus sample per variant, plus full-size passages
    sample = questions[:: max(1, len(questions) // args.latency_sample)][: args.latency_sample]
    thresholds = {k: x["not_found"]["threshold"] for k, x in summary["variants"].items()}
    lat = measure_latency(sample, SWEEP, thresholds)
    summary["bench"] = bench.run(corpus_text(specs), BENCH_SIZES)
    for v in SWEEP:
        summary["variants"][v.name]["latency"] = report.variant_latency(v, lat.get(v.name), summary["bench"])
    print("latency done", flush=True)

    # 3. "rerank when ambiguous" for each depth-10 length (skip cosine from that variant's signals), then the default
    for v in [v for v in SWEEP if v.reranks and v.rerank_top == 10 and v.tokens >= 128]:
        thr = summary["variants"][v.name]["not_found"]["threshold"]
        gated = dataclasses.replace(v, name=f"{v.name}+ambiguous", rerank_when="ambiguous",
                                    skip_rerank_cosine=report.skip_cosine(rows, v))
        GATED.append(gated)
        for r in rows:
            r["runs"][gated.name] = ask(r["q"], gated, reranker, threshold=thr)
        summary["variants"][gated.name] = report.variant_quality(rows, gated, ids, fixed_threshold=thr)
        summary["variants"][gated.name]["skip_rerank_cosine"] = gated.skip_rerank_cosine
        gated_lat = measure_latency(sample, [gated], {gated.name: thr})[gated.name]
        summary["variants"][gated.name]["latency"] = report.variant_latency(gated, gated_lat, summary["bench"])
        lat[gated.name] = gated_lat
    default = report.choose_default(summary["variants"])
    summary["default"] = default
    base = next(v for v in [*SWEEP, *GATED] if v.name == default["name"])
    thr = summary["variants"][base.name]["not_found"]["threshold"]
    summary["skip_rerank_cosine"] = base.skip_rerank_cosine
    for r in rows:  # the default at its own threshold: `found` then drives answers and the rewrite pass
        r["runs"][base.name] = ask(r["q"], base, reranker, threshold=thr)

    # 4. the default in depth: pages, answers, rewrite, stages
    summary["page_accuracy"] = report.page_accuracy(rows, ids, pages, base.name)
    summary["latency_stages"] = report.stage_latency(lat[base.name])
    summary["rewrite"] = rewrite_pass(rows, ids, base, thr)
    if not args.no_answers:
        summary["answers"] = report.answers(rows, ids, base.name)
    summary["ingest"] = [{k: d[k] for k in ("key", "chunks", "parents", "tokens", "pages", "ms")} for d in ingested]
    summary["config"] = {"embed_model": ingested[0]["embed_model"], "budget_ms": report.BUDGET_MS}

    RESULTS.mkdir(parents=True, exist_ok=True)
    out = RESULTS / f"rag_{time.strftime('%Y%m%d_%H%M%S')}.json"
    raw = [{"id": r["q"].id, "question": r["q"].question,
            "runs": {m: {k: v for k, v in run.items() if k != "results"} | {
                "results": [{k: x[k] for k in ("document_id", "section_path", "page", "rrf_score", "rerank_score")}
                            for x in run["results"]]} for m, run in r["runs"].items()}} for r in rows]
    out.write_text(json.dumps({"summary": summary, "questions": raw}, indent=2, default=str), encoding="utf-8")
    print(report.markdown(summary))
    print(f"\nraw results: {out}")


if __name__ == "__main__":
    main()
