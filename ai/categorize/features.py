"""A transaction as model features: hashed pieces of the narration, plus direction, size and date. Bump FEATURES_VERSION
when this changes, so old models aren't used.
"""

from __future__ import annotations

from collections.abc import Sequence

import math
import re

import numpy as np
from scipy import sparse
from sklearn.feature_extraction import FeatureHasher
from sklearn.feature_extraction.text import HashingVectorizer

from ai.categorize.schemas import Txn

FEATURES_VERSION = 1
N_CHAR = 2**15
N_TOKENS = 2**12

_DIGITS = re.compile(r"\d+")
_SEPARATORS = re.compile(r"[^A-Z0-9@.&]+")

_chars = HashingVectorizer(analyzer="char_wb", ngram_range=(3, 5), n_features=N_CHAR, alternate_sign=False,
                           norm="l2", lowercase=False)
_tokens = FeatureHasher(n_features=N_TOKENS, input_type="string", alternate_sign=False)


def clean_narration(narration: str) -> str:
    """"UPI/DR/500007/SWIGGY/YESB/swiggy@ybl" → "UPI DR 0 SWIGGY YESB SWIGGY@YBL"."""
    s = _DIGITS.sub("0", narration.upper())
    return " ".join(_SEPARATORS.sub(" ", s).split())


def merchant_key(t: Txn) -> str:
    """Who the money went to or came from, as one comparable string: the counterparty Node parsed, else the UPI
    handle, else the narration with digits folded (card rows carry no counterparty)."""
    if t.counterparty:
        return "cp:" + clean_narration(t.counterparty)
    if t.upi_handle:
        return "vpa:" + t.upi_handle.lower()
    return "n:" + clean_narration(t.narration)


def tokens(t: Txn) -> list[str]:
    out = [f"w={w}" for w in clean_narration(t.narration).split() if w != "0"]
    if t.counterparty:
        out += [f"cp={w}" for w in clean_narration(t.counterparty).split()]
    if t.channel:
        out.append(f"ch={t.channel.upper()}")
    if t.upi_handle:
        handle = t.upi_handle.lower()
        out += [f"vpa={handle}", f"vpa_bank={handle.rsplit('@', 1)[-1]}"]
    rupees = abs(t.amount_paise) / 100
    out += [f"acct={t.account_type}", f"sign={'out' if t.amount_paise < 0 else 'in'}",
            f"amt_bucket={_bucket(rupees)}", f"round={rupees % 100 == 0}", f"weekday={t.date.weekday()}",
            f"month_part={'start' if t.date.day <= 7 else 'end' if t.date.day >= 25 else 'mid'}"]
    return out


def matrix(txns: Sequence[Txn]) -> sparse.csr_matrix:
    chars = _chars.transform([clean_narration(t.narration) for t in txns])
    toks = _tokens.transform([tokens(t) for t in txns])
    amounts = np.array([[math.log10(1 + abs(t.amount_paise) / 100)] for t in txns], dtype=np.float32)
    return sparse.csr_matrix(sparse.hstack([chars, toks, sparse.csr_matrix(amounts)], dtype=np.float32))


def _bucket(rupees: float) -> int:
    return 0 if rupees < 1 else int(math.log(rupees, 3))
