"""The saved facts as a block in the chat prompt. They are background, never a source of totals."""

from __future__ import annotations

from ai.memory.keys import CHAT_MAX_CHARS, CHAT_MAX_FACTS
from ai.memory.schemas import MemoryFact

HEADER = ("What the user has told you (confirmed by them; use it as background, e.g. which account is the salary "
          "account; it is not a source of totals: amounts still come from tools):")


def capped(memory: list[MemoryFact]) -> list[MemoryFact]:
    out: list[MemoryFact] = []
    chars = 0
    for f in memory:
        if len(out) >= CHAT_MAX_FACTS or chars + len(f.fact) > CHAT_MAX_CHARS:
            break
        out.append(f)
        chars += len(f.fact)
    return out


def block(memory: list[MemoryFact]) -> str:
    """The system-prompt block, or "" when there are no facts."""
    facts = capped(memory)
    return f"{HEADER}\n" + "\n".join(f"- {f.fact}" for f in facts) if facts else ""


def texts(memory: list[MemoryFact]) -> list[str]:
    """The fact texts the number check reads amounts from (like amounts the user typed in the question)."""
    return [f.fact for f in capped(memory)]
