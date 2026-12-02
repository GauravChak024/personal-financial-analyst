"""Checks a document before it is opened: it exists, isn't huge, and is the kind expected."""

from __future__ import annotations

from pathlib import Path

from ai.errors import WorkerError
from ai.extract.filetype import FileType, sniff

MAX_BYTES = 50 * 1024 * 1024


def checked_path(path_str: str, allowed: set[FileType], what: str) -> tuple[Path, FileType]:
    path = Path(path_str)
    if not path.is_file():
        raise WorkerError("not_found", "no such file")
    if path.stat().st_size > MAX_BYTES:
        raise WorkerError("unsupported_file", f"file is larger than {MAX_BYTES // (1024 * 1024)} MB")
    kind = sniff(path)
    if kind not in allowed:
        raise WorkerError("unsupported_file", f"not a {what}")
    return path, kind
