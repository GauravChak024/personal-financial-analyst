"""A minimal writer for old Excel files (.xls), like the ones some banks still export. Standard library only."""

from __future__ import annotations

import struct
from datetime import date, datetime

SECTOR = 512
FREE, END, FATSECT, NOSTREAM = 0xFFFFFFFF, 0xFFFFFFFE, 0xFFFFFFFD, 0xFFFFFFFF
MIN_STREAM = 4096  # smaller streams would belong in the mini stream, which this writer doesn't do

Cell = str | int | float | date | datetime | None


# ── BIFF8 ────────────────────────────────────────────────────────────────────
def _rec(rtype: int, data: bytes) -> bytes:
    return struct.pack("<HH", rtype, len(data)) + data


def _bof(stream_type: int) -> bytes:  # 0x0005 workbook globals, 0x0010 worksheet
    return _rec(0x0809, struct.pack("<HHHHII", 0x0600, stream_type, 0x0DBB, 0x07CC, 0, 0x0006))


def _xf(format_index: int, style: bool) -> bytes:
    type_prot = 0xFFF5 if style else 0x0001  # style XF, or cell XF whose parent is style XF 0
    return _rec(0x00E0, struct.pack("<HHHBBBBIIH", 0, format_index, type_prot, 0x20, 0, 0, 0, 0, 0, 0x20C0))


def _unicode(s: str, lenlen: int) -> bytes:
    n = struct.pack("<H" if lenlen == 2 else "<B", len(s))
    return n + b"\x01" + s.encode("utf-16-le")


def _excel_serial(d: date | datetime) -> float:
    dt = d if isinstance(d, datetime) else datetime(d.year, d.month, d.day)
    return (dt - datetime(1899, 12, 30)).total_seconds() / 86400


def _cells(rows: list[list[Cell]]) -> bytes:
    out = b""
    for r, row in enumerate(rows):
        for c, v in enumerate(row):
            if v is None:
                continue
            if isinstance(v, str):
                out += _rec(0x0204, struct.pack("<HHH", r, c, 15) + _unicode(v, 2))
            elif isinstance(v, (date, datetime)):
                out += _rec(0x0203, struct.pack("<HHHd", r, c, 16, _excel_serial(v)))
            else:
                out += _rec(0x0203, struct.pack("<HHHd", r, c, 15, float(v)))
    return out


def biff8_workbook(sheets: dict[str, list[list[Cell]]]) -> bytes:
    # 15 style XFs + cell XF 15 (General) + cell XF 16 (format 14: a built-in date format)
    xfs = b"".join(_xf(0, True) for _ in range(15)) + _xf(0, False) + _xf(14, False)
    bodies = [_bof(0x0010) + _cells(rows) + _rec(0x000A, b"") for rows in sheets.values()]
    bound_len = sum(4 + 6 + len(_unicode(n, 1)) for n in sheets)
    offset = len(_bof(0x0005)) + len(xfs) + bound_len + 4  # + globals EOF
    bounds = b""
    for name, body in zip(sheets, bodies):
        bounds += _rec(0x0085, struct.pack("<IBB", offset, 0, 0) + _unicode(name, 1))
        offset += len(body)
    return _bof(0x0005) + xfs + bounds + _rec(0x000A, b"") + b"".join(bodies)


# ── OLE2 compound file ───────────────────────────────────────────────────────
def _dir_entry(name: str, kind: int, left: int, right: int, child: int, start: int, size: int) -> bytes:
    raw = (name.encode("utf-16-le") + b"\x00\x00") if name else b""
    return (raw.ljust(64, b"\x00") + struct.pack("<HBB", len(raw), kind, 1 if name else 0)
            + struct.pack("<III", left, right, child) + b"\x00" * 16 + b"\x00" * 4 + b"\x00" * 16
            + struct.pack("<IIi", start, size, 0))


def ole2(streams: dict[str, bytes]) -> bytes:
    """Streams laid out one after another from sector 2 (sector 0 = FAT, sector 1 = directory)."""
    assert len(streams) <= 3, "one directory sector holds root + 3 entries"
    fat = [FATSECT, END]
    data = b""
    entries = [b""]  # root placeholder
    sector = 2
    names = list(streams)
    for i, name in enumerate(names):
        body = streams[name].ljust(MIN_STREAM, b"\x00")
        body = body.ljust(-(-len(body) // SECTOR) * SECTOR, b"\x00")
        n = len(body) // SECTOR
        fat += list(range(sector + 1, sector + n)) + [END]
        right = i + 2 if i + 1 < len(names) else NOSTREAM  # siblings chained to the right
        entries.append(_dir_entry(name, 2, NOSTREAM, right, NOSTREAM, sector, len(streams[name].ljust(MIN_STREAM, b"\x00"))))
        data += body
        sector += n
    assert len(fat) <= SECTOR // 4, "fixture too large for one FAT sector"
    entries[0] = _dir_entry("Root Entry", 5, NOSTREAM, NOSTREAM, 1, END, 0)
    while len(entries) < 4:
        entries.append(_dir_entry("", 0, NOSTREAM, NOSTREAM, NOSTREAM, 0, 0))
    header = (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 16 + struct.pack("<HHHHH", 0x3E, 3, 0xFFFE, 9, 6)
              + b"\x00" * 6 + struct.pack("<IIIIIIIII", 0, 1, 1, 0, MIN_STREAM, END, 0, END, 0)
              + struct.pack("<109I", 0, *([FREE] * 108)))
    fat_sector = struct.pack(f"<{SECTOR // 4}I", *(fat + [FREE] * (SECTOR // 4 - len(fat))))
    return header + fat_sector + b"".join(entries) + data


def write_xls(path, sheets: dict[str, list[list[Cell]]]) -> None:
    path.write_bytes(ole2({"Workbook": biff8_workbook(sheets)}))
