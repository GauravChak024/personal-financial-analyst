"""Code's checks on a proposed fact: allowed topic, short, not known already, and really in the user's own words."""

from __future__ import annotations

import re

from ai.memory.keys import KEYS, MAX_FACT_CHARS, MAX_PROPOSALS
from ai.memory.schemas import MemoryFact

_NUMBER = re.compile(r"\d(?:[\d,]*\d)?(?:\.\d+)?\s*(?:k\b|lakhs?\b|lacs?\b|l\b|crores?\b|cr\b)?", re.IGNORECASE)
_WORD = re.compile(r"[a-z][a-z']+")
_SCALE = {"k": 1_000, "lakh": 100_000, "lakhs": 100_000, "lac": 100_000, "lacs": 100_000, "l": 100_000,
          "crore": 10_000_000, "crores": 10_000_000, "cr": 10_000_000}
# Words a fact may add when it rephrases the message in the third person; they don't count for or against it.
_FILLER = {"the", "and", "for", "with", "from", "into", "that", "this", "has", "have", "had", "are", "was", "were",
           "is", "user", "users", "their", "they", "them", "his", "her", "uses", "use", "using", "per", "each", "every",
           "month", "monthly", "year", "years", "yearly", "old", "aged", "lives", "live", "works", "work", "pays", "pay", "gets", "get", "who",
           "its", "being", "been", "currently", "now", "rupees", "rs", "inr", "about", "around", "his/her"}


def tidy(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def numbers(text: str) -> set[float]:
    """Every number in the text as a value: "₹25,000" → 25000, "25k" → 25000, "1.5 lakh" → 150000."""
    out: set[float] = set()
    for m in _NUMBER.finditer(text):
        raw = m.group(0).lower()
        unit = re.sub(r"[\d,.\s]", "", raw)
        digits = re.sub(r"[^\d.]", "", raw.replace(unit, "") if unit else raw)
        try:
            value = float(digits)
        except ValueError:
            continue
        out.add(value * _SCALE.get(unit, 1))
    return out


def _stems(text: str) -> set[str]:
    return {w[:4] for w in _WORD.findall(text.lower()) if len(w) >= 3 and w not in _FILLER}


def grounded(fact: str, message: str) -> str | None:
    """None when the fact is written from the message; otherwise why not."""
    missing = numbers(fact) - numbers(message)
    if missing:
        return f"number not in the message: {', '.join(f'{n:g}' for n in sorted(missing))}"
    stems = _stems(fact)
    if stems and len(stems & _stems(message)) * 2 < len(stems):
        return "not in the user's own words"
    return None


def _same(a: str, b: str) -> bool:
    norm = lambda s: tidy(s).lower().rstrip(".!")  # noqa: E731
    return norm(a) == norm(b)


def keep(proposals: list[dict], message: str, existing: list[MemoryFact]) -> tuple[list[dict], list[dict]]:
    """The model's proposals → (kept, dropped with a reason)."""
    kept: list[dict] = []
    dropped: list[dict] = []
    for p in proposals:
        key = p.get("key") if p.get("key") in KEYS else "other"
        fact = tidy(str(p.get("fact") or ""))
        source = "learned" if p.get("source") == "learned" else "stated"
        reason = None
        if not fact:
            reason = "empty"
        elif len(fact) > MAX_FACT_CHARS:
            reason = f"longer than {MAX_FACT_CHARS} characters"
        elif any(e.key == key and _same(e.fact, fact) for e in existing):
            reason = "already known"
        elif any(k["key"] == key and _same(k["fact"], fact) for k in kept):
            reason = "repeated"
        elif len(kept) >= MAX_PROPOSALS:
            reason = f"more than {MAX_PROPOSALS}"
        else:
            reason = grounded(fact, message)
        if reason:
            dropped.append({"key": key, "fact": fact, "reason": reason})
        else:
            kept.append({"key": key, "fact": fact, "source": source})
    return kept, dropped
