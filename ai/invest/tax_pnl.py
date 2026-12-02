"""POST /extract-tax-pnl: a broker's yearly tax report to a list of sales."""

from __future__ import annotations

import time
from collections.abc import Callable

from ai.errors import WorkerError
from ai.extract.extractor import extract_file
from ai.extract.header import fingerprint
from ai.invest import pnl_lots, pnl_prompt
from ai.invest.pnl_profile import PnlProfile, ProfileError, check
from ai.invest.pnl_tables import Table, find_table
from ai.layout.masking import mask_rows
from ai.llm import LLMConfig, LLMOutputError, LLMReply, chat_json

ATTEMPTS = 2
SAMPLE_LOTS = 15


def extract_tax_pnl(path: str, llm: LLMConfig, profile: PnlProfile | None = None,
                    chat: Callable[..., LLMReply] | None = None) -> dict:
    t0 = time.perf_counter()
    extracted = extract_file(path)
    try:
        table, warnings = find_table(extracted["sheets"])
    except ValueError as e:
        raise WorkerError("invalid_profile", str(e)) from None
    lot_rows = [table.rows[i] for i in table.lot_rows]
    replies: list[LLMReply] = []
    notes: list[str] = []
    used = _reusable(profile, table, lot_rows, notes)
    if used is None:
        used, replies = infer(table, llm, chat or chat_json)
    profile = used
    found = pnl_lots.lots(table, profile)
    totals = pnl_lots.statement_totals(table.rows)
    return {
        "lots": found,
        "totals": totals,
        "checks": pnl_lots.checks(found, totals),
        "profile": {**profile.model_dump(), "sheet": table.sheet, "header_line": table.header_index + 1,
                    "fingerprint": fingerprint(table.rows[table.header_index])},
        "file_sha256": extracted["file_sha256"],
        "warnings": extracted["warnings"] + warnings,
        "notes": notes,
        "llm": {"model": replies[-1].model if replies else None,
                "prompt_tokens": sum(r.prompt_tokens or 0 for r in replies) if replies else None,
                "completion_tokens": sum(r.completion_tokens or 0 for r in replies) if replies else None,
                "ms": sum(r.ms for r in replies)},
        "ms": round((time.perf_counter() - t0) * 1000),
    }


def _reusable(saved: PnlProfile | None, table: Table, lot_rows: list, notes: list[str]) -> PnlProfile | None:
    if saved is None or saved.header != table.header:
        return None
    try:
        check(saved, table.header, lot_rows)
    except ProfileError as e:
        notes.append(f"saved profile no longer fits ({e}); inferred again")
        return None
    notes.append("saved profile reused")
    return saved


def infer(table: Table, llm: LLMConfig, chat: Callable[..., LLMReply]) -> tuple[PnlProfile, list[LLMReply]]:
    view = table.lots_view()[: 1 + SAMPLE_LOTS]
    assert table.facts is not None
    isins = pnl_prompt.isin_columns(table.lots_view())
    masked = mask_rows(view, 0)
    msgs = pnl_prompt.messages(masked, table.facts, isins)
    schema = pnl_prompt.schema(table.facts, isins)
    lot_rows = [table.rows[i] for i in table.lot_rows]
    replies: list[LLMReply] = []
    error = "no answer"
    for _ in range(ATTEMPTS):
        try:
            reply = chat(llm, msgs, schema, max_tokens=400)
        except LLMOutputError as e:
            error = str(e)
            continue
        replies.append(reply)
        try:
            profile = PnlProfile(header=table.header, **reply.content)
            check(profile, table.header, lot_rows)
            return profile, replies
        except (ProfileError, ValueError, TypeError) as e:
            error = str(e) if isinstance(e, ProfileError) else "the answer is missing fields"
            msgs = msgs + [{"role": "assistant", "content": reply.raw},
                           {"role": "user", "content": f"That mapping is wrong: {error}. Answer again."}]
    raise WorkerError("invalid_profile", f"the model's column mapping did not fit the file: {error}")

