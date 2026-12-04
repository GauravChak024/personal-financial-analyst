"""Times the reranker on full-size passages. The eval's clauses are short, but real policies have longer ones."""

from __future__ import annotations

import time

import httpx

from ai.rag.config import rerank_url

QUERY = "What is the waiting period for pre-existing diseases under the policy?"


def passages(text: str, n: int, tokens: int) -> list[str]:
    """n windows of ~tokens×4 characters, each starting elsewhere in the text (no shared prefixes to cache)."""
    size = tokens * 4
    step = max(1, (len(text) - size) // max(n, 1))
    return [text[i * step:i * step + size] for i in range(n)]


def run(text: str, sizes: list[tuple[int, int]]) -> list[dict]:
    url = rerank_url() + "/rerank"
    httpx.post(url, json={"model": "rerank", "query": "warm up", "documents": ["x"]}, timeout=60)
    out = []
    for n, tokens in sizes:
        docs = passages(text, n, tokens)
        t0 = time.perf_counter()
        r = httpx.post(url, json={"model": "rerank", "query": QUERY, "documents": docs, "top_n": n}, timeout=300)
        r.raise_for_status()
        ms = (time.perf_counter() - t0) * 1000
        used = int(r.json().get("usage", {}).get("prompt_tokens", 0))
        out.append({"n": n, "tokens": tokens, "prompt_tokens": used, "ms": round(ms), "tok_per_s": round(used / ms
                                                                                                        * 1000)})
    return out
