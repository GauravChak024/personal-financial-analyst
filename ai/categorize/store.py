"""The categoriser's files under data/categoriser/: trained versions, which one is active, the example index.

Writes go to a temp file first, so a reader never sees half a file.
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path

from ai import config

LOCK = threading.RLock()


def base() -> Path:
    return config.data_dir("PFA_CATEGORISER_DIR", "categoriser")


def versions_dir() -> Path:
    return base() / "versions"


def examples_dir() -> Path:
    d = base() / "examples"
    d.mkdir(exist_ok=True)
    return d


def write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def write_json(path: Path, obj) -> None:
    write_bytes(path, json.dumps(obj, indent=2).encode("utf-8"))


def read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def active_version() -> str | None:
    return (read_json(base() / "active.json", {}) or {}).get("version")


def set_active(version: str) -> None:
    write_json(base() / "active.json", {"version": version})


def next_version() -> str:
    d = versions_dir()
    nums = [int(p.name[1:]) for p in d.iterdir() if p.name[1:].isdigit()] if d.exists() else []
    return f"v{max(nums, default=0) + 1}"
