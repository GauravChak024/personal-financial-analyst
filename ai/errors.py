"""The worker's error: a short code Node acts on, plus a message for the user. Never put a key or statement text in it."""

from __future__ import annotations

# Codes Node relies on plus a few generic ones.
STATUS = {
    "bad_request": 400,
    "password_protected": 422,
    "not_found": 404,
    "unsupported_file": 415,
    "scanned_pdf": 422,
    "invalid_profile": 422,
    "llm_unavailable": 503,
    # knowledge base
    "unsupported_type": 415,
    "empty_document": 422,
    "embed_unavailable": 503,
    "rerank_unavailable": 503,
}


class WorkerError(Exception):
    def __init__(self, code: str, message: str):
        if code not in STATUS:
            raise ValueError(f"unknown error code {code!r}")
        super().__init__(message)
        self.code = code
        self.message = message

    @property
    def status(self) -> int:
        return STATUS[self.code]


def password_protected(kind: str) -> WorkerError:
    """Protected files are refused: the app never asks for or handles a password."""
    return WorkerError("password_protected",
                       f"this {kind} is password-protected. Please upload an open copy: open it with its password and "
                       f"save (or print to PDF) a copy without one, or download your bank's CSV/Excel export instead.")
