"""Picks the parser for a document."""

from __future__ import annotations

from pathlib import Path

from ai.errors import WorkerError
from ai.rag import parse_html, parse_pdf, parse_text
from ai.rag.types import ParsedDoc

PDF = {".pdf"}
HTML = {".html", ".htm", ".xhtml"}
TEXT = {".txt", ".md", ".markdown", ".text"}


def kind_of(path: Path) -> str:
    ext = path.suffix.lower()
    head = path.read_bytes()[:512].lstrip().lower()
    if ext in PDF or head.startswith(b"%pdf"):
        return "pdf"
    if ext in HTML or head.startswith((b"<!doctype html", b"<html")):
        return "html"
    if ext in TEXT:
        return "text"
    raise WorkerError("unsupported_type", f"unsupported document type {ext or '(none)'}: use PDF, HTML, TXT or MD")


def parse_file(path: str | Path) -> ParsedDoc:
    p = Path(path)
    if not p.is_file():
        raise WorkerError("not_found", "no such file")
    kind = kind_of(p)
    reader = {"pdf": parse_pdf.read, "html": parse_html.read, "text": parse_text.read}[kind]
    doc = reader(p)
    if not any(b.text.strip() for b in doc.blocks):
        raise WorkerError("empty_document", "the document has no readable text")
    return doc
