"""The memory requests."""

from __future__ import annotations

from pydantic import BaseModel, Field

from ai.llm import LLMConfig


class MemoryFact(BaseModel):
    key: str = Field(min_length=1, max_length=40)
    fact: str = Field(min_length=1, max_length=400)


class ExtractRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    existing: list[MemoryFact] = Field(default_factory=list, max_length=200)
    llm: LLMConfig
