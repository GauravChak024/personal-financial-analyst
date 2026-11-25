"""What a file really is, from its first bytes. Some banks save HTML as .xls."""

from __future__ import annotations

from enum import Enum
from pathlib import Path

OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"


class FileType(Enum):
    PDF = "pdf"
    XLSX = "xlsx"
    XLS = "xls"  # BIFF inside OLE2
    ENCRYPTED_OOXML = "encrypted_ooxml"  # password-protected .xlsx: OLE2 holding EncryptionInfo + EncryptedPackage
    HTML = "html"  # "Excel" exports that are really an HTML table
    TEXT = "text"  # CSV / TSV
    UNKNOWN = "unknown"


def sniff(path: Path) -> FileType:
    head = _read_head(path)
    if head.startswith(b"%PDF"):
        return FileType.PDF
    if head.startswith(b"PK\x03\x04"):
        return FileType.XLSX
    if head.startswith(OLE2_MAGIC):
        return _ole2_kind(path)
    if _looks_html(head):
        return FileType.HTML
    if _looks_text(head):
        return FileType.TEXT
    return FileType.UNKNOWN


def _read_head(path: Path, n: int = 4096) -> bytes:
    with path.open("rb") as f:
        return f.read(n)


def _ole2_kind(path: Path) -> FileType:
    from xlrd import compdoc

    try:
        names = {e.name for e in compdoc.CompDoc(path.read_bytes()).dirlist}
    except Exception:
        return FileType.UNKNOWN
    if "EncryptionInfo" in names or "EncryptedPackage" in names:
        return FileType.ENCRYPTED_OOXML
    if "Workbook" in names or "Book" in names:
        return FileType.XLS
    return FileType.UNKNOWN


def _looks_html(head: bytes) -> bool:
    s = head.lstrip(b"\xef\xbb\xbf \t\r\n").lower()
    return s.startswith((b"<html", b"<!doctype html", b"<table"))


_CONTROL = set(range(32)) - {9, 10, 12, 13}  # bytes that never appear in a CSV (tab, LF, FF, CR excepted)


def _looks_text(head: bytes) -> bool:
    if _CONTROL.intersection(head):
        return False
    for enc in ("utf-8", "cp1252"):
        try:
            head.decode(enc)
            return True
        except UnicodeDecodeError as e:
            if enc == "utf-8" and e.start >= len(head) - 3:  # a multi-byte char cut at the 4 KB boundary
                return True
    return False
