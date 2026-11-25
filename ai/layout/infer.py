"""POST /infer-layout: code finds the facts, the model says which column means what, code checks the answer."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field

from ai.errors import WorkerError
from ai.extract.cells import Row
from ai.layout import balance_check, detect, masking, prompt, validate
from ai.layout.profile import LayoutProfile
from ai.llm import LLMConfig, LLMOutputError, LLMReply, chat_json

SAMPLE_ROWS = 30
ATTEMPTS = 2

__all__ = ["LLMConfig", "infer_layout", "infer"]


@dataclass
class Inference:
    """Everything the eval wants to see; the route returns only `response`."""
    profile: LayoutProfile
    masked: list[Row]
    replies: list[LLMReply]
    first_answer: dict | None  # the model's first mapping, before retries and the balance check
    notes: list[str] = field(default_factory=list)

    def response(self) -> dict:
        model = self.replies[-1].model if self.replies else None  # None: the model never answered usefully
        return {
            "profile": self.profile.model_dump(),
            "masked_sample": self.masked,
            "notes": self.notes,
            "llm": {"model": model,
                    "prompt_tokens": _total(r.prompt_tokens for r in self.replies),
                    "completion_tokens": _total(r.completion_tokens for r in self.replies),
                    "ms": sum(r.ms for r in self.replies)},
        }


def infer_layout(rows: list[Row], header_guess: int, llm: LLMConfig, rejected: dict | None = None) -> dict:
    return infer(rows, header_guess, llm, rejected=rejected).response()


MEANINGS = ("date_column", "narration_column", "amount_style", "debit_column", "credit_column", "amount_column",
            "balance_column")


def same_mapping(profile: LayoutProfile, rejected: dict) -> bool:
    got = profile.model_dump()
    return all(got.get(k) == rejected.get(k) for k in MEANINGS)


def infer(rows: list[Row], header_guess: int, llm: LLMConfig, chat: Callable[..., LLMReply] | None = None,
          rejected: dict | None = None) -> Inference:
    """rejected (the user's "read the layout again"): a profile that read this file wrongly; the same column mapping
    is not accepted a second time, so the model's retry or the balance arithmetic has to find another one."""
    chat = chat or chat_json  # looked up per call so tests can patch it
    rows = [list(r) for r in rows[:SAMPLE_ROWS]]
    if header_guess >= len(rows) or not any(rows[header_guess]):
        raise WorkerError("bad_request", "header_guess does not point at a non-empty row of the sample")
    facts = detect.analyse(rows, header_guess)
    if not facts.record_rows:
        raise WorkerError("invalid_profile", "no transaction rows (a date and other values) under the header")
    masked = masking.mask_rows(rows, header_guess)
    msgs = prompt.messages(masked, facts)
    schema = prompt.schema(facts)
    if rejected:
        wrong = json.dumps({k: rejected.get(k) for k in MEANINGS}, ensure_ascii=False)
        msgs = [*msgs[:-1], {**msgs[-1], "content": f"{msgs[-1]['content']}\n\nAn earlier mapping read this file wrongly, "
                             f"so at least one of its columns is wrong: {wrong}. Give a different mapping."}]
    replies: list[LLMReply] = []
    error = "no answer"
    for _ in range(ATTEMPTS):
        try:
            reply = chat(llm, msgs, schema)
        except LLMOutputError as e:
            error = str(e)
            continue
        replies.append(reply)
        try:
            profile = assemble(reply.content, facts, rows)
            validate.check(profile, facts, rows)
            if rejected and same_mapping(profile, rejected):
                raise validate.ProfileError("it is the same mapping that already read this file wrongly")
        except validate.ProfileError as e:
            error = str(e)
            msgs = msgs + [{"role": "assistant", "content": reply.raw},
                           {"role": "user", "content": f"That mapping is wrong: {error}. Answer again."}]
            continue
        profile, note = balance_check.check_and_repair(profile, facts, rows)
        if rejected and same_mapping(profile, rejected):
            error = "the balance check led back to the mapping that already read this file wrongly"
            break
        return Inference(profile, masked, replies, replies[0].content, [note] if note else [])
    # The model's answers didn't fit: let the arithmetic decide if exactly one assignment adds up.
    found = balance_check.search(facts, rows)
    if found is not None and not (rejected and same_mapping(found, rejected)):
        validate.check(found, facts, rows)
        note = f"layout chosen by the balance check; the model's answers did not fit ({error})"
        return Inference(found, masked, replies, replies[0].content if replies else None, [note])
    raise WorkerError("invalid_profile", f"the model's layout did not fit the file: {error}")


def assemble(answer: dict, facts: detect.Facts, rows: list[Row]) -> LayoutProfile:
    """Model's column meanings + code facts → a full LayoutProfile."""
    try:
        date_col = facts.column(answer["date_column"])
        narration = facts.column(answer["narration_column"])
        style = answer["amount_style"]
    except (KeyError, TypeError):
        raise validate.ProfileError("the answer is missing fields") from None
    if date_col is None:
        raise validate.ProfileError(f"date_column {json.dumps(answer.get('date_column'))} is not a header column")
    if narration is None:
        raise validate.ProfileError(f"narration_column {json.dumps(answer.get('narration_column'))} is not a "
                                    "header column")
    if not date_col.date_formats:
        raise validate.ProfileError(f'"{date_col.name}" values match none of the supported date formats')
    split = style == "debit_credit_columns"
    try:
        return LayoutProfile(
            header_line=facts.header_index + 1,
            date_column=date_col.name,
            date_format=date_col.date_formats[0],  # type: ignore[arg-type]
            narration_column=narration.name,
            amount_style=style,
            debit_column=answer.get("debit_column") if split else None,
            credit_column=answer.get("credit_column") if split else None,
            amount_column=None if split else answer.get("amount_column"),
            balance_column=answer.get("balance_column"),
            number_format=facts.number_format,  # type: ignore[arg-type]
            multiline_narration=detect.has_continuation_rows(rows, facts.header_index, date_col.index,
                                                             narration.index),
        )
    except ValueError as e:  # pydantic: a value outside the profile's enums
        raise validate.ProfileError(f"invalid value ({e.__class__.__name__})") from None


def _total(values) -> int | None:
    vs = [v for v in values if v is not None]
    return sum(vs) if vs else None
