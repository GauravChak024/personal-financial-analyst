"""POST /extract-cas: reads a mutual-fund statement with casparser."""

from __future__ import annotations

import time

from ai.errors import WorkerError, password_protected
from ai.extract.filetype import FileType
from ai.invest import cas_map
from ai.invest.files import checked_path


def extract_cas(path_str: str) -> dict:
    path, _ = checked_path(path_str, {FileType.PDF}, "PDF (a CAS is a PDF from CAMS, KFintech, NSDL or CDSL)")
    t0 = time.perf_counter()
    data = read(str(path))
    out = cas_map.to_contract(data)
    out["ms"] = round((time.perf_counter() - t0) * 1000)
    return out


def read(path: str):
    import casparser
    from casparser.exceptions import CASParseError, IncorrectPasswordError

    try:
        return casparser.read_cas_pdf(path, "")
    except IncorrectPasswordError:
        raise password_protected("CAS PDF") from None
    except CASParseError as e:
        msg = str(e)
        if "identify the CAS issuer" in msg:
            raise WorkerError("unsupported_file", "not a CAS from CAMS, KFintech, NSDL or CDSL") from None
        raise WorkerError("unsupported_file", "casparser could not read this CAS") from None
    except (ValueError, KeyError, IndexError, ArithmeticError):  # a layout casparser half-understands
        raise WorkerError("unsupported_file", "casparser could not read this CAS") from None
