"""A Form 16's text, with names, PAN and other personal details masked before the model sees it. Amounts, dates and
section numbers stay exactly as printed.
"""

from __future__ import annotations

import re
from pathlib import Path

from ai.errors import WorkerError, password_protected

PAN = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
TAN = re.compile(r"\b[A-Z]{4}\d{5}[A-Z]\b")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
PHONE = re.compile(r"(?<!\d)(?:\+91[\s-]?)?[6-9]\d{9}(?!\d)")
AMOUNT = re.compile(r"^-?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?$")
SECTION = re.compile(r"^\d+[A-Z]{0,4}(?:\(\w{1,4}\))*$")  # 17, 80CCD(1B), 10(13A), 192(2B), 115BAC(1A)
DATE = re.compile(r"^\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}$")
AY = re.compile(r"Assessment\s+Year\s*:?\s*(\d{4})\s*-\s*(\d{2,4})", re.I)
OPT_OUT = re.compile(r"opting\s+out\s+of\s+taxation\s+u/?s\.?\s*115BAC\s*\(1A\)\s*\??\s*:?\s*(Yes|No)", re.I)
PLACEHOLDERS = ("[PAN]", "[TAN]", "[EMAIL]", "[PHONE]")
TOKEN = re.compile(r"[A-Za-z0-9(),./\-]+|[^A-Za-z0-9(),./\-]+")

# Words of the prescribed Form 16 (Parts A and B) and common employer variants. Anything else is masked.
VOCAB = frozenset("""
a account accounts act add address admissible aggregate allowance allowances amount an and annexure any applicable
as assessment assistance at attach available bank based been being books by capacity cash central certificate
certify chapter charitable chargeable cit claimed complete concession contained contribution contributions correct
credited cum current date daughter death declared deducted deductible deduction deductions deductor deposit deposited
deposits designation details do documents donations due education e employee employees employer employers employment
encashment entertainment equivalent etc exempt exemption extent for form from fund funds given government gratuity
gross has head health hereby higher house housing i if in income information institutions insurance interest is it
leave less lieu life limited loan loss notified no number numbers of offered on or original other paid pan part
particulars pay payable pension per period perquisites person place premia private profits property provident
provisions pvt quarter quarterly quarters receipt received records relief remitted rent reported respect
responsible retirement rebate rs rule salaries salary savings scheme section senior signature son sources specified
standard statement statements sum summary surcharge tan tax taxable taxation taxpayer tds the thereon this to total
transferred travel true u under verification wherever whether which with working year yes s cess claim citizen
opting out by ltd limited value certain taken that above source net see bank deductors annexure vi email phone mr mrs ms shri smt
""".split())


def read_text(path: Path) -> str:
    import pdfplumber
    from pdfminer.pdfdocument import PDFPasswordIncorrect
    from pdfplumber.utils.exceptions import PdfminerException

    try:
        pdf = pdfplumber.open(path, password="")
    except PdfminerException as e:
        if e.args and isinstance(e.args[0], PDFPasswordIncorrect):
            raise password_protected("Form 16 PDF") from None
        raise WorkerError("unsupported_file", "not a readable PDF") from None
    with pdf:
        pages = [page.extract_text() or "" for page in pdf.pages]
    if not any(p.strip() for p in pages):
        raise WorkerError("scanned_pdf", "this Form 16 has no text layer (scanned); download the PDF from TRACES "
                                         "or your employer's portal")
    return "\n".join(pages)


def tax_year(text: str) -> str | None:
    """Assessment Year 2026-27 → tax year "2025-26"."""
    m = AY.search(text)
    if not m:
        return None
    start = int(m.group(1)) - 1
    return f"{start}-{str(start + 1)[2:]}"


def regime(text: str) -> str:
    m = OPT_OUT.search(text)
    if not m:
        return "unknown"
    return "old" if m.group(1).lower() == "yes" else "new"


def employer_label(text: str) -> str | None:
    """"TAN …234E": enough to tell two employers apart, nothing more."""
    m = TAN.search(text)
    return f"TAN ••••••{m.group(0)[-4:]}" if m else None


def mask(text: str) -> str:
    text = PAN.sub("[PAN]", text)
    text = TAN.sub("[TAN]", text)
    text = EMAIL.sub("[EMAIL]", text)
    text = PHONE.sub("[PHONE]", text)
    return "\n".join(_mask_line(line) for line in text.splitlines())


def _mask_line(line: str) -> str:
    masked = "".join(_mask_token(tok) for tok in TOKEN.findall(line))
    return re.sub(r"NAME(?:[\s,.]+NAME)+", "NAME", masked)


def _mask_token(tok: str) -> str:
    if not re.search(r"[A-Za-z0-9]", tok) or tok in PLACEHOLDERS:
        return tok  # punctuation, or already masked
    core = tok.strip(",.:;")
    bare = core.strip("()")
    if AMOUNT.match(bare):
        digits = bare.replace(",", "")
        if "." not in digits and "," not in bare and len(digits) >= 6:
            return tok.replace(bare, "9" * len(digits))  # a receipt number or PIN code, not an amount
        return tok
    if SECTION.match(core) or SECTION.match(bare) or DATE.match(bare) or re.fullmatch(r"Q[1-4]", bare):
        return tok
    if all(w.lower() in VOCAB or re.fullmatch(r"\d+[a-z]{0,2}|[A-Za-z]?", w) for w in re.split(r"[/\-().]", bare)):
        return tok
    return tok.replace(bare, "NAME")
