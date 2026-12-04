"""The knowledge-base requests."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Collection = Literal["personal", "tax-rules", "web-cache"]


class IngestRequest(BaseModel):
    document_id: int | str
    path: str
    collection: Collection
    doc_type: str = "other"
    tax_year: str | None = None
    title: str = ""
    source_url: str | None = None


class Filters(BaseModel):
    collections: list[str] | None = None
    tax_year: str | None = None  # also keeps documents without a tax year (policies, agreements)
    doc_types: list[str] | None = None
    document_ids: list[int | str] | None = None
    exclude_document_ids: list[int | str] | None = None  # expired, or another tax year (Node decides)

    def empty(self) -> bool:
        return not (self.collections or self.tax_year or self.doc_types or self.document_ids
                    or self.exclude_document_ids)


class RetrieveRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    filters: Filters = Field(default_factory=Filters)
    k: int = Field(default=5, ge=1, le=20)
    rewrite: bool = False
