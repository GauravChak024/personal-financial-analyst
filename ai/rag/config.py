"""Search settings from the config file. The values were chosen by the retrieval eval, not guessed."""

from __future__ import annotations

from dataclasses import dataclass

from ai import config

DEFAULTS = {"threshold": 0.045, "candidates": 30, "rerankTop": 10, "rerankMaxChars": 512, "rrfK": 60,
            "wholeDocumentTokens": 8000, "rerankWhen": "ambiguous", "skipRerankCosine": 0.58}


@dataclass(frozen=True)
class Settings:
    threshold: float
    candidates: int
    rrf_k: int
    whole_document_tokens: int
    rerank_top: int = 10
    rerank_max_chars: int = 512
    rerank_when: str = "ambiguous"  # or "always"
    skip_rerank_cosine: float = 0.58


def settings() -> Settings:
    block = {**DEFAULTS, **config.settings().get("rag", {}).get("retrieval", {})}
    return Settings(float(block["threshold"]), int(block["candidates"]), int(block["rrfK"]),
                    int(block["wholeDocumentTokens"]), int(block["rerankTop"]), int(block["rerankMaxChars"]),
                    str(block["rerankWhen"]), float(block["skipRerankCosine"]))


def rerank_url() -> str:
    return config.server_url("rerank", "PFA_RERANK_URL")
