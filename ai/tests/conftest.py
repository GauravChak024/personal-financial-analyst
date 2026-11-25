"""Shared fixtures: the made-up statements, generated once per run. Real statements never enter tests."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GENERATOR = ROOT / "evals" / "synthetic" / "generate.py"


@pytest.fixture(scope="session")
def statements(tmp_path_factory) -> Path:
    out = tmp_path_factory.mktemp("seed7")
    subprocess.run([sys.executable, str(GENERATOR), "--seed", "7", "--out", str(out)], check=True,
                   capture_output=True)
    return out / "statements"


@pytest.fixture(scope="session")
def unseen_files(tmp_path_factory) -> dict[str, Path]:
    from evals.synthetic.unseen import write_all

    return write_all(tmp_path_factory.mktemp("unseen"), seed=7)


@pytest.fixture(autouse=True)
def _own_agent_db(tmp_path, monkeypatch):
    """Every test gets its own agent checkpoint db: never data/agent.db (the app's), never another test's."""
    monkeypatch.setenv("PFA_AGENT_DB", str(tmp_path / "agent.db"))
