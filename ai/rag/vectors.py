"""The vector index. Exact search: with a few thousand pieces it takes about a millisecond.

Writes change a copy and swap it in, so a search never sees half an update.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import numpy as np

from ai.rag import store

# faiss's SWIG stubs type its Python wrappers (add_with_ids(x, ids), search(x, k, params=…)) wrongly: Any.
_cache: dict[str, tuple[float, Any]] = {}  # path → (mtime, index)


def path() -> Path:
    return store.base() / "vectors.faiss"


def load() -> Any:
    import faiss

    p = path()
    if not p.exists():
        return None
    key, mtime = str(p), p.stat().st_mtime
    hit = _cache.get(key)
    if hit and hit[0] == mtime:
        return hit[1]
    index = faiss.read_index(str(p))
    _cache[key] = (mtime, index)
    return index


def replace(remove_ids: list[int], add_ids: list[int], vecs: np.ndarray | None = None) -> list[str]:
    """Removes `remove_ids`, adds `vecs` under `add_ids`, saves. Returns warnings (a dimension change)."""
    import faiss

    warnings: list[str] = []
    current: Any = load()
    index: Any = faiss.clone_index(current) if current is not None else None
    if index is not None and remove_ids:
        index.remove_ids(np.asarray(remove_ids, dtype=np.int64))
    if add_ids and vecs is not None:
        dim = int(vecs.shape[1])
        if index is not None and index.d != dim:
            warnings.append(f"embedding dimension changed ({index.d} → {dim}): vector index restarted; re-index the "
                            "other documents")
            index = None
        if index is None:
            index = faiss.IndexIDMap2(faiss.IndexFlatIP(dim))
        index.add_with_ids(np.ascontiguousarray(vecs, dtype=np.float32), np.asarray(add_ids, dtype=np.int64))
    if index is not None:
        _save(index)
    return warnings


def search(vec: np.ndarray, k: int, allowed: list[int] | None) -> list[tuple[int, float]]:
    """(chunk id, cosine) best first; `allowed` restricts the ids (None = all)."""
    import faiss

    index: Any = load()
    if index is None or index.ntotal == 0 or allowed == [] or vec.shape[-1] != index.d:
        return []
    q = np.ascontiguousarray(vec.reshape(1, -1), dtype=np.float32)
    params = None
    if allowed is not None:
        sel = faiss.IDSelectorBatch(np.asarray(allowed, dtype=np.int64))
        params = faiss.SearchParameters(sel=sel)  # type: ignore[call-arg]
    scores, ids = index.search(q, min(k, index.ntotal), params=params)
    return [(int(i), float(s)) for i, s in zip(ids[0], scores[0]) if i != -1]


def size_bytes() -> int:
    p = path()
    return p.stat().st_size if p.exists() else 0


def _save(index: Any) -> None:
    import faiss

    p = path()
    tmp = p.with_name(p.name + ".tmp")
    faiss.write_index(index, str(tmp))
    os.replace(tmp, p)
    _cache[str(p)] = (p.stat().st_mtime, index)
