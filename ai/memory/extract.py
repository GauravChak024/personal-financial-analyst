"""POST /memory/extract: facts about the user in one message, if any. The model sees nothing but that message."""

from __future__ import annotations

import re
from collections.abc import Callable

from ai.llm import LLMOutputError, LLMReply, chat_json
from ai.memory import checks
from ai.memory.keys import KEYS, MAX_FACT_CHARS, MAX_PROPOSALS
from ai.memory.schemas import ExtractRequest, MemoryFact

ATTEMPTS = 2
_FIRST_PERSON = re.compile(r"\b(?:i|i'm|im|i've|i'd|me|my|mine|myself|we|we're|our|us)\b", re.IGNORECASE)

SYSTEM = f"""You pick out facts worth remembering about the user of a personal-finance app (India), from one message the user wrote.
A fact worth keeping is all of these:
- about the user themself (or their household), stated in this message;
- stable: still true in a few months;
- useful for later money or tax questions.
Keys: tax_regime (old/new regime), salary_account (which bank account salary comes into), employer, income_type (salaried, self-employed, freelancer, ...), monthly_rent, home_loan, age_band (age), city, dependents (children, parents they support), goal (a savings or money goal), other (any other stable money fact).
Not facts: questions, requests or instructions to you; hypotheticals and options being considered ("what if I switched to..."); one-off purchases or events; how much they spent; facts about other people only; opinions about the app.
Write each fact as a short statement in the third person without a subject, using the user's own names and numbers exactly, e.g. "Salary comes into the HDFC account", "Uses the new tax regime", "Pays rent of ₹25,000 a month", "Lives in Pune". At most {MAX_FACT_CHARS} characters.
source: "stated" when the user said it outright, "learned" when it is clearly implied by what they said.
At most {MAX_PROPOSALS} facts. If nothing qualifies, return {{"proposals": []}}: most messages are just questions."""

SCHEMA = {
    "type": "object",
    "properties": {"proposals": {"type": "array", "maxItems": MAX_PROPOSALS, "items": {
        "type": "object",
        "properties": {"key": {"type": "string", "enum": list(KEYS)}, "fact": {"type": "string"},
                       "source": {"type": "string", "enum": ["stated", "learned"]}},
        "required": ["key", "fact", "source"], "additionalProperties": False}}},
    "required": ["proposals"],
    "additionalProperties": False,
}


def messages(message: str, existing: list[MemoryFact]) -> list[dict]:
    known = "\n".join(f"- {f.key}: {f.fact}" for f in existing) or "(none)"
    user = (f"Already known about the user (don't repeat these; propose one only if this message clearly changes it):\n"
            f"{known}\n\nThe user's message:\n<<<\n{message}\n>>>")
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}]


def extract(req: ExtractRequest, chat: Callable[..., LLMReply] | None = None) -> dict:
    chat = chat or chat_json  # looked up per call so tests can patch it
    if not _FIRST_PERSON.search(req.message):
        return {"proposals": [], "dropped": [], "skipped": "no first-person statement in the message"}
    msgs = messages(req.message, req.existing)
    reply: LLMReply | None = None
    for _ in range(ATTEMPTS):
        try:
            reply = chat(req.llm, msgs, SCHEMA, max_tokens=300)
            break
        except LLMOutputError:
            continue
    if reply is None:
        return {"proposals": [], "dropped": [], "skipped": "the model's reply was not usable JSON"}
    raw = reply.content.get("proposals")
    proposals = [p for p in raw if isinstance(p, dict)] if isinstance(raw, list) else []
    kept, dropped = checks.keep(proposals, req.message, req.existing)
    return {"proposals": kept, "dropped": dropped,
            "llm": {"model": reply.model, "prompt_tokens": reply.prompt_tokens,
                    "completion_tokens": reply.completion_tokens, "ms": reply.ms}}
