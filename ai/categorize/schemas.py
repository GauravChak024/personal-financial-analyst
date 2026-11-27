"""The /categorize and /train requests."""

from __future__ import annotations

from datetime import date as Date
from typing import Literal

from pydantic import BaseModel, Field

from ai.llm import LLMConfig


class Txn(BaseModel):
    id: int
    date: Date
    narration: str
    amount_paise: int  # signed: negative = money out
    channel: str | None = None
    counterparty: str | None = None
    upi_handle: str | None = None
    account_type: Literal["savings", "credit_card"] | str = "savings"


class Category(BaseModel):
    id: int
    name: str
    description: str | None = None
    kind: str | None = None  # expense, income, investment, transfer, other: limits which direction it fits


class Label(Txn):
    category_id: int
    labelled_at: str | None = None


class CategorizeRequest(BaseModel):
    transactions: list[Txn]
    categories: list[Category] = Field(min_length=1)
    llm: LLMConfig | None = None
    use_llm: bool = True


class TrainRequest(BaseModel):
    labels: list[Label]
    categories: list[Category] = Field(min_length=1)
    min_labels: int = Field(default=200, ge=1)
