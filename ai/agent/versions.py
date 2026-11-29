"""A hash of each skill and of the shared prompts, stored with every answer, so a bad one can be traced to the exact text."""

from __future__ import annotations

import hashlib
from functools import lru_cache
from pathlib import Path

AGENT_DIR = Path(__file__).resolve().parent
PROMPT_FILES = ("prompts.py", "router.py")


def content_version(*texts: str) -> str:
    """First 10 hex of sha256 over the texts, newlines normalised (a checkout with CRLF gets the same version)."""
    h = hashlib.sha256()
    for t in texts:
        h.update(t.replace("\r\n", "\n").encode("utf-8"))
        h.update(b"\0")
    return h.hexdigest()[:10]


@lru_cache(maxsize=1)
def prompts_version() -> str:
    return content_version(*((AGENT_DIR / f).read_text(encoding="utf-8") for f in PROMPT_FILES))
