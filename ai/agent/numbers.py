"""The number check: every rupee amount and count in an answer must come from this question's tool results.

Also allowed: a sum of up to three tool amounts or a difference of two ("Swiggy and Zomato together"), and amounts the
user wrote in the question or in a saved fact. Tool results hold paise, except tax results, which hold rupees.
"""

from __future__ import annotations

import re
from itertools import combinations

_NUM = r"\d(?:[\d,]*\d)?(?:\.\d+)?"  # 1,12,400.50 — never ends in a comma ("₹21,000, roughly")
_RUPEES = re.compile(rf"(?:₹|\bRs\.?|\bINR)\s?(-?{_NUM})", re.IGNORECASE)
_COUNT = re.compile(r"(?<![\d.,])\b(\d(?:[\d,]*\d)?)\s+(?:transactions?|payments?|orders?|charges?|times|visits?|withdrawals?|"
                    r"purchases?|debits?|credits?|entries)\b", re.IGNORECASE)
_TOOL_RUPEES = re.compile(rf"(?:₹|\bRs\.?|\bINR)\s?(-?{_NUM})", re.IGNORECASE)
_TOOL_GROUPED = re.compile(r"(?<![\w.,])\d{1,3}(?:,\d{2,3})+(?:\.\d+)?(?![\w,])")  # 1,50,000 or 2,500.50
_TOOL_NUMBER = re.compile(r"(?<![\w.])-?\d+(?:\.\d+)?(?![\w.])")
_ESTIMATE = re.compile(r'"estimate"\s*:\s*true')
MAX_SUM_TERMS = 3
MAX_SUM_POOL = 80  # 3-term sums over at most 80 distinct amounts (~82K combinations)


def to_paise(text: str) -> int | None:
    try:
        return round(float(text.replace(",", "")) * 100)
    except ValueError:
        return None


def tool_values(tool_texts: list[str]) -> tuple[set[int], set[int]]:
    """(amounts in paise, plain integers) found in the tool results."""
    amounts: set[int] = set()
    ints: set[int] = set()
    for text in tool_texts:
        rupee_ints = bool(_ESTIMATE.search(text))
        for m in _TOOL_RUPEES.finditer(text):
            p = to_paise(m.group(1))
            if p is not None:
                amounts.add(abs(p))
        no_rupees = _TOOL_RUPEES.sub(" ", text)
        for m in _TOOL_GROUPED.finditer(no_rupees):
            p = to_paise(m.group(0))
            if p is not None:
                amounts.add(abs(p))  # a display figure in rupees ("12,00,000" in a document)
        for m in _TOOL_NUMBER.finditer(no_rupees):
            raw = m.group(0)
            if "." in raw:
                p = to_paise(raw)
                if p is not None:
                    amounts.add(abs(p))  # a decimal rupee figure
                    amounts.add(abs(round(float(raw))))  # or decimal paise from SQL (AVG(out_paise) = 415833.33)
                continue
            n = abs(int(raw))
            ints.add(n)
            amounts.add(n)  # integers in tool results are paise amounts (or counts)
            if rupee_ints:
                amounts.add(n * 100)  # a rules-pack value in whole rupees
    return amounts, ints


def unverified(answer: str, tool_texts: list[str], question: str = "", facts: list[str] | None = None,
               combos: bool = True) -> list[str]:
    """combos=False (year reviews): a figure must equal a tool value itself, not a sum or difference."""
    amounts, ints = tool_values(tool_texts)
    amounts |= question_amounts(question)
    amounts |= question_amounts(" ".join(facts or []))  # the user's confirmed memory facts count the same way
    sums = _sums(amounts) if combos else set()
    bad = []
    for m in _RUPEES.finditer(answer):
        p = to_paise(m.group(1))
        if p is None or abs(p) == 0:
            continue
        if abs(p) not in amounts and abs(p) not in sums:
            bad.append(m.group(0).strip())
    for m in _COUNT.finditer(answer):
        n = int(m.group(1).replace(",", ""))
        if n > 1 and n not in ints and (not combos or n not in _small_sums(ints)):
            bad.append(m.group(0).strip())
    return list(dict.fromkeys(bad))


def question_amounts(question: str) -> set[int]:
    """Every number in the question, read as rupees (paise out), with or without a ₹/Rs/INR sign."""
    out = set()
    for m in re.finditer(_NUM, question):
        p = to_paise(m.group(0))
        if p:
            out.add(abs(p))
    return out


def _sums(amounts: set[int]) -> set[int]:
    pool = sorted(a for a in amounts if a > 0)[-MAX_SUM_POOL:] if len(amounts) > MAX_SUM_POOL else \
        sorted(a for a in amounts if a > 0)
    out: set[int] = {abs(a - b) for a, b in combinations(pool, 2)}
    for k in range(2, MAX_SUM_TERMS + 1):
        out.update(sum(c) for c in combinations(pool, k))
    return out


def _small_sums(ints: set[int]) -> set[int]:
    pool = sorted(i for i in ints if 0 < i < 10_000)[:60]
    return {a + b for a, b in combinations(pool, 2)}
