"""A minimal PDF writer for test files: text, lines, pages and an optional password. Standard library only."""

from __future__ import annotations

import hashlib
import struct
from dataclasses import dataclass, field
from pathlib import Path

PAD = bytes.fromhex("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A")
PERMISSIONS = -44  # print + copy allowed
DOC_ID = hashlib.md5(b"pfa-synthetic").digest()

# Helvetica advance widths (1/1000 em) for the characters numbers use; other characters use an average.
_WIDTHS = {**{d: 556 for d in "0123456789"}, ",": 278, ".": 278, " ": 278, "-": 333, "D": 722, "C": 722, "r": 333}


def text_width(s: str, size: float) -> float:
    return sum(_WIDTHS.get(ch, 560) for ch in s) * size / 1000


@dataclass
class Page:
    width: float = 842  # A4 landscape, points
    height: float = 595
    ops: list[str] = field(default_factory=list)

    def text(self, x: float, y: float, s: str, size: float = 8, right: bool = False, bold: bool = False) -> None:
        """y is measured from the top of the page, like a reader would. `bold` uses Helvetica-Bold (/F2)."""
        if right:
            x -= text_width(s, size)
        esc = s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        font = "F2" if bold else "F1"
        self.ops.append(f"BT /{font} {size} Tf {x:.2f} {self.height - y:.2f} Td ({esc}) Tj ET")

    def line(self, x0: float, y0: float, x1: float, y1: float) -> None:
        self.ops.append(f"0.5 w {x0:.2f} {self.height - y0:.2f} m {x1:.2f} {self.height - y1:.2f} l S")


def write_pdf(path: Path, pages: list[Page], password: str | None = None) -> None:
    key = _key(password) if password is not None else None
    objs: list[bytes] = []  # objects 1..n

    def add(body: bytes) -> int:
        objs.append(body)
        return len(objs)

    catalog = add(b"")  # filled in below
    pages_obj = add(b"")
    font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    bold = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    kids = []
    for p in pages:
        num = len(objs) + 1
        stream = "\n".join(p.ops).encode("cp1252")
        if key:
            stream = _rc4(_obj_key(key, num), stream)
        add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
        kids.append(add(b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %g %g] /Contents %d 0 R "
                        b"/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> >>"
                        % (pages_obj, p.width, p.height, num, font, bold)))
    objs[catalog - 1] = b"<< /Type /Catalog /Pages %d 0 R >>" % pages_obj
    objs[pages_obj - 1] = (b"<< /Type /Pages /Kids [" + b" ".join(b"%d 0 R" % k for k in kids)
                           + b"] /Count %d >>" % len(kids))
    encrypt = add(_encrypt_dict(password)) if password is not None else None

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    trailer = b"<< /Size %d /Root %d 0 R /ID [<%s> <%s>]" % (len(objs) + 1, catalog, DOC_ID.hex().encode(),
                                                             DOC_ID.hex().encode())
    if encrypt:
        trailer += b" /Encrypt %d 0 R" % encrypt
    out += b"trailer\n" + trailer + b" >>\nstartxref\n%d\n%%%%EOF\n" % xref
    path.write_bytes(bytes(out))


# ── standard security handler, revision 2 (PDF 1.4 spec, algorithms 3.1–3.4) ──
def _pad(pw: str) -> bytes:
    return (pw.encode("latin-1") + PAD)[:32]


def _owner_value(password: str) -> bytes:
    return _rc4(hashlib.md5(_pad(password + "-owner")).digest()[:5], _pad(password))


def _key(password: str) -> bytes:
    h = hashlib.md5(_pad(password) + _owner_value(password) + struct.pack("<i", PERMISSIONS) + DOC_ID)
    return h.digest()[:5]


def _encrypt_dict(password: str) -> bytes:
    o = _owner_value(password).hex().encode()
    u = _rc4(_key(password), PAD).hex().encode()
    return b"<< /Filter /Standard /V 1 /R 2 /O <%s> /U <%s> /P %d >>" % (o, u, PERMISSIONS)


def _obj_key(key: bytes, num: int) -> bytes:
    return hashlib.md5(key + num.to_bytes(3, "little") + b"\x00\x00").digest()[: len(key) + 5]


def _rc4(key: bytes, data: bytes) -> bytes:
    s = list(range(256))
    j = 0
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) % 256
        s[i], s[j] = s[j], s[i]
    out = bytearray()
    i = j = 0
    for b in data:
        i = (i + 1) % 256
        j = (j + s[i]) % 256
        s[i], s[j] = s[j], s[i]
        out.append(b ^ s[(s[i] + s[j]) % 256])
    return bytes(out)
