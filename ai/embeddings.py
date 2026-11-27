"""Text to vectors with the local embedding server, cached on disk. Text is never sent to a cloud server."""

from __future__ import annotations

import hashlib
import sqlite3
from collections.abc import Callable
from contextlib import closing
from functools import lru_cache
from urllib.parse import urlparse

import httpx
import numpy as np

from ai import config
from ai.errors import WorkerError

BATCH = 64
TIMEOUT_S = 60
EMBED_ALIAS = "embed"

Embedder = Callable[[list[str]], np.ndarray]


@lru_cache(maxsize=1)
def model_name() -> str:
    """The GGUF the server runs (llama-server /props), so cache entries never mix two models. Read once per
    process: restart the worker after swapping the embedding model."""
    try:
        props = httpx.get(config.server_url("embed", "PFA_EMBED_URL").removesuffix("/v1") + "/props", timeout=5).json()
        return props["model_path"].replace("\\", "/").split("/")[-1].removesuffix(".gguf")
    except Exception:
        return EMBED_ALIAS


def embed(texts: list[str], model: str | None = None) -> np.ndarray:
    """(len(texts), dim) float32, normalised. Cached; only misses go to the server."""
    if not texts:
        return np.zeros((0, 0), dtype=np.float32)
    model = model or model_name()
    keys = [hashlib.sha256(f"{model}\n{t}".encode("utf-8")).hexdigest() for t in texts]
    with closing(_cache()) as db:
        found = {k: np.frombuffer(v, dtype=np.float32) for k, v in
                 _select(db, list(set(keys)))}
        missing = [i for i, k in enumerate(keys) if k not in found]
        for start in range(0, len(missing), BATCH):
            chunk = missing[start:start + BATCH]
            vecs = embed_uncached([texts[i] for i in chunk])
            for i, v in zip(chunk, vecs):
                found[keys[i]] = v
            db.executemany("INSERT OR REPLACE INTO emb (key, vec) VALUES (?, ?)",
                           [(keys[i], found[keys[i]].tobytes()) for i in chunk])
            db.commit()
    return np.stack([found[k] for k in keys])


def embed_uncached(texts: list[str]) -> list[np.ndarray]:
    url = config.server_url("embed", "PFA_EMBED_URL")
    if urlparse(url).hostname not in ("127.0.0.1", "localhost", "::1"):
        raise WorkerError("llm_unavailable", "the embedding server must be local")
    try:
        r = httpx.post(url + "/embeddings", json={"model": EMBED_ALIAS, "input": texts}, timeout=TIMEOUT_S)
        r.raise_for_status()
        data = sorted(r.json()["data"], key=lambda d: d["index"])
    except (httpx.HTTPError, KeyError, ValueError):
        raise WorkerError("llm_unavailable", "the embedding server is not answering") from None
    out = []
    for d in data:
        v = np.asarray(d["embedding"], dtype=np.float32)
        out.append(v / max(float(np.linalg.norm(v)), 1e-12))
    return out


def _cache() -> sqlite3.Connection:
    db = sqlite3.connect(config.data_dir("PFA_CATEGORISER_DIR", "categoriser") / "embed_cache.sqlite", timeout=30)
    db.execute("CREATE TABLE IF NOT EXISTS emb (key TEXT PRIMARY KEY, vec BLOB NOT NULL)")
    return db


def _select(db: sqlite3.Connection, keys: list[str]):
    for start in range(0, len(keys), 500):
        part = keys[start:start + 500]
        yield from db.execute(f"SELECT key, vec FROM emb WHERE key IN ({','.join('?' * len(part))})", part)
