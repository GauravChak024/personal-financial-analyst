"""POST /categorize: the trained model if it is confident and has seen this merchant, else the LLM with similar examples.

Confidence alone isn't enough: on a merchant it never saw, XGBoost is confidently wrong, because it recognises the
payment text around the name.
"""

from __future__ import annotations

from collections.abc import Callable

from ai import embeddings
from ai.categorize import direction, examples, llm_stage, model, store
from ai.categorize.schemas import CategorizeRequest
from ai.errors import WorkerError
from ai.llm import LLMReply

MODEL_HANDOFF = 0.85
UNFAMILIAR_CAP = 0.5


def categorize(req: CategorizeRequest, chat: Callable[..., LLMReply] | None = None,
               embedder: embeddings.Embedder | None = None) -> dict:
    by_id = {c.id: c for c in req.categories}
    txns = req.transactions
    results: list[dict | None] = [None] * len(txns)
    version = store.active_version()
    active = model.load(version)
    if active is not None:
        for i, p in enumerate(model.predict(active, txns)):
            c = by_id.get(p.category_id)
            if c is not None and direction.fits(c, txns[i].amount_paise):  # else the LLM gets a go
                conf = p.probability if p.familiar else min(p.probability, UNFAMILIAR_CAP)
                results[i] = _result(txns[i].id, p.category_id, conf, "model")
    else:
        version = None

    usage = llm_stage.Usage()
    todo = [i for i, r in enumerate(results) if r is None or r["confidence"] < MODEL_HANDOFF]
    if todo and req.use_llm and req.llm is not None:
        batch = [txns[i] for i in todo]
        try:
            neighbours = examples.nearest(batch, embedder=embedder)
        except WorkerError:  # embedding server down: the LLM still answers, without examples
            neighbours = [[] for _ in batch]
        answers, usage = llm_stage.categorize(batch, neighbours, req.categories, req.llm, chat=chat)
        for i, a in zip(todo, answers):
            if a is not None:
                results[i] = _result(txns[i].id, a.category_id, a.confidence, "llm", a.reason, a.examples)

    llm = {"model": usage.model, "calls": usage.calls, "prompt_tokens": usage.prompt_tokens,
           "completion_tokens": usage.completion_tokens, "ms": usage.ms}
    if usage.error:
        llm["error"] = usage.error
    return {"results": [r or _result(t.id, None, None, None) for r, t in zip(results, txns)],
            "model_version": version, "llm": llm}


def _result(txn_id: int, category_id: int | None, confidence: float | None, source: str | None,
            reason: str | None = None, example_ids: list[int] | None = None) -> dict:
    return {"id": txn_id, "category_id": category_id,
            "confidence": None if confidence is None else round(confidence, 4), "source": source,
            "reason": reason, "examples": example_ids or []}
