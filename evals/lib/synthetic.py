"""The made-up statements the evals use, written on first use."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SYNTH = ROOT / "evals" / "synthetic"
TODAY = "2026-03-31"  # the synthetic year ends here; questions like "last 3 months" are relative to it

CATEGORIES = ["Salary", "Rent", "EMI", "Food delivery", "Restaurants", "Groceries", "Fuel", "Shopping",
              "Subscriptions", "Insurance-Health", "Tax-saving investments", "Cash", "Interest", "Transfer",
              "Credit card bill", "Uncategorised"]


def ensure_synthetic(seed: int) -> Path:
    out = SYNTH / "out" / f"seed{seed}"
    if not (out / "truth.jsonl").exists():
        subprocess.run([sys.executable, str(SYNTH / "generate.py"), "--seed", str(seed)], check=True)
    return out
