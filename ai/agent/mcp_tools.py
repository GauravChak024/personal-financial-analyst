"""The agent's tools: one MCP session to Node per question. Tools are discovered from the server, never listed here."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING

import httpx

from ai.agent.schemas import AgentError, MCPConfig

if TYPE_CHECKING:
    from mcp import ClientSession
    from mcp.types import Tool

TIMEOUT_S = 30
# A calculator's main figures, for its one-line summary
HEADLINES = ("final_value", "monthly_sip_needed", "time_needed", "maturity_amount", "annual_return", "future_cost",
             "worth_in_todays_money", "real_return", "emi", "tenure", "total_interest")


@dataclass
class ToolOutcome:
    """A tool's answer. A tool's own failure is an answer too (`error`), so the model can read it and try again."""

    name: str
    text: str  # what the model sees
    data: dict | None
    evidence_id: str | None
    summary: str  # one line, for the UI and for later questions
    error: str | None = None


class ToolBox:
    def __init__(self, session: ClientSession, tools: list[Tool]):
        self._session = session
        self._tools = {t.name: t for t in tools}

    def specs(self, allowed: list[str]) -> list[dict]:
        """The tools a skill may use, in OpenAI's function format."""
        return [{"type": "function", "function": {"name": t.name, "description": t.description or "", "parameters": t.inputSchema}}
                for name, t in self._tools.items() if name in allowed]

    async def call(self, name: str, args: dict, _call_id: str) -> ToolOutcome:
        if name not in self._tools:
            return _failed(name, f"unknown tool {name}")
        try:
            result = await self._session.call_tool(name, args, read_timeout_seconds=timedelta(seconds=TIMEOUT_S))
        except Exception as e:  # the connection broke mid-question
            return _failed(name, f"{type(e).__name__}: {str(e)[:200]}")
        text = "".join(getattr(c, "text", "") for c in result.content)
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = None
        if not isinstance(data, dict):
            return _failed(name, text[:300] or "tool error") if result.isError else ToolOutcome(name, text, None, None, "no structured result")
        return ToolOutcome(name, text, data, data.get("evidence_id"), summarise(name, data, data.get("error")), data.get("error"))


def _failed(name: str, error: str) -> ToolOutcome:
    return ToolOutcome(name, json.dumps({"error": error}), None, None, f"error: {error[:160]}", error)


def _counted(n: int, noun: str) -> str:
    return f"{n} {noun}{'' if n == 1 else 's'}"


def summarise(name: str, data: dict | None, error: str | None) -> str:
    """One line from whatever the result offers: '3 rows, total ₹45,210.00'."""
    if error:
        return f"error: {error[:160]}"
    if not data:
        return "no structured result"
    if isinstance(data.get("found"), bool) and isinstance(data.get("results"), list):  # search_docs
        n = len(data["results"])
        return _counted(n, "document section") if data["found"] and n else "not found in documents"
    headline = [f"{k.replace('_', ' ')} {data[k]}" for k in HEADLINES if isinstance(data.get(k), str)]
    if headline:
        return ", ".join(headline[:3])
    parts = []
    if isinstance(data.get("count"), int):
        parts.append(_counted(data["count"], "transaction"))
    elif isinstance(data.get("row_count"), int):
        parts.append(_counted(data["row_count"], "row"))
    elif isinstance(data.get("rows"), list):
        parts.append(_counted(len(data["rows"]), "row"))
    if data.get("total"):
        parts.append(f"total {data['total']}")
    if data.get("truncated"):
        parts.append("truncated")
    return ", ".join(parts) or "done"


@asynccontextmanager
async def open_toolbox(cfg: MCPConfig) -> AsyncGenerator[ToolBox]:
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    try:
        async with (httpx.AsyncClient(headers=cfg.headers, timeout=TIMEOUT_S) as http,
                    streamable_http_client(cfg.url, http_client=http) as (read, write, _), ClientSession(read, write) as session):
            await session.initialize()
            yield ToolBox(session, (await session.list_tools()).tools)
    except Exception as e:
        # anyio wraps whatever happened inside the session in groups: give callers the real error
        causes = _leaves(e)
        if any(isinstance(x, (httpx.ConnectError, httpx.ConnectTimeout, ConnectionError)) for x in causes):
            raise AgentError("mcp_unavailable", "can't reach the finance tools (MCP server)") from None
        raise causes[0] from None


def _leaves(e: BaseException) -> list[BaseException]:
    if isinstance(e, BaseExceptionGroup):
        return [x for inner in e.exceptions for x in _leaves(inner)]
    return [e, *([e.__cause__] if e.__cause__ else [])]
