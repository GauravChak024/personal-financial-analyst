"""Paths, settings and local server addresses for the whole worker."""

from __future__ import annotations

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def settings() -> dict:
    """config.example.json with config.json on top, the same way Node reads them."""
    cfg = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))
    override = ROOT / "config.json"
    if override.exists():
        mine = json.loads(override.read_text(encoding="utf-8"))
        cfg["servers"].update(mine.pop("servers", {}))
        cfg.update(mine)
    return cfg


def server_url(name: str, env: str) -> str:
    """The address of a local model server from the settings, or from an environment variable."""
    if os.environ.get(env):
        return os.environ[env].rstrip("/")
    return f"http://127.0.0.1:{settings()['servers'][name]['port']}/v1"


def data_dir(env: str, name: str) -> Path:
    """A folder the worker owns under data/, created if missing. The environment variable moves it (tests, evals)."""
    d = Path(os.environ.get(env) or ROOT / "data" / name)
    d.mkdir(parents=True, exist_ok=True)
    return d
