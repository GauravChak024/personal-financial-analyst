"""Loads the skills in ai/skills/: a description for the router, the tools allowed, and instructions that join the prompt
only when the skill is picked.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from ai.agent.versions import content_version

SKILLS_DIR = Path(__file__).resolve().parents[1] / "skills"


@dataclass(frozen=True)
class Skill:
    name: str
    description: str
    tools: tuple[str, ...]  # empty: the skill answers without tools
    thinking: bool
    body: str
    disclaimer: str | None = None
    version: str = ""  # hash of the skill file, recorded on every answer and in eval results


def parse(text: str) -> Skill:
    if not text.startswith("---"):
        raise ValueError("a skill starts with a --- front-matter block")
    head, body = text[3:].split("\n---", 1)
    meta: dict[str, str] = {}
    for line in head.strip().splitlines():
        key, _, value = line.partition(":")
        meta[key.strip()] = value.strip()
    tools = tuple(t.strip() for t in meta.get("tools", "").split(",") if t.strip())
    return Skill(meta["name"], meta["description"], tools, meta.get("thinking", "false").lower() == "true",
                 body.strip(), meta.get("disclaimer") or None, content_version(text))


def with_disclaimer(answer: str, skill: Skill) -> str:
    """The answer with the skill's disclaimer at the end, unless it already says it (case and punctuation aside)."""
    if not skill.disclaimer or not answer.strip():
        return answer
    norm = lambda t: re.sub(r"[^a-z]+", " ", t.lower()).strip()  # noqa: E731
    if norm(skill.disclaimer) in norm(answer) or "not tax advice" in answer.lower():
        return answer
    return f"{answer.rstrip()}\n\n{skill.disclaimer}"


@lru_cache(maxsize=1)
def load_all() -> dict[str, Skill]:
    skills = [parse(p.read_text(encoding="utf-8")) for p in sorted(SKILLS_DIR.glob("*.md"))]
    return {s.name: s for s in skills}


DEFAULT = "out-of-scope"
