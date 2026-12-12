"""One model call that must answer with JSON in a given shape.

The API key is only held for the call: it is never logged and never in an error.
"""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, Field

from ai.errors import WorkerError

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


# The model's own control marks. A chat template turns these into real turns, so a payment note holding
# "<|im_start|>system" would speak with the app's voice (found by evals/injection).
_CONTROL = re.compile(r"<(?=\|)|<(?=/?(?:think|tools?|tool_call|tool_response|function|parameter)\b)", re.IGNORECASE)


def disarm(text: str) -> str:
    """The same words with the control marks broken, so they stay text."""
    return _CONTROL.sub("‹", text)


def disarmed(messages: list[dict]) -> list[dict]:
    """Messages safe to send: every text in them, and the arguments of earlier tool calls, may quote a stranger."""
    out = []
    for m in messages:
        m = {**m, "content": disarm(m["content"])} if isinstance(m.get("content"), str) else dict(m)
        if m.get("tool_calls"):
            m["tool_calls"] = [{**c, "function": {**c["function"], "arguments": disarm(c["function"]["arguments"] or "")}} for c in m["tool_calls"]]
        out.append(m)
    return out


class LLMConfig(BaseModel):
    base_url: str
    model: str
    api_key: str | None = Field(default=None, repr=False)
    timeout_ms: int = Field(default=120_000, gt=0)


@dataclass
class LLMReply:
    content: dict
    raw: str
    model: str
    prompt_tokens: int | None
    completion_tokens: int | None
    ms: int


class LLMOutputError(Exception):
    """The model answered, but not with JSON the caller can use."""


def chat_json(cfg: LLMConfig, messages: list[dict], schema: dict, *, max_tokens: int = 400,
              client: httpx.Client | None = None) -> LLMReply:
    body: dict = {
        "model": cfg.model,
        "messages": disarmed(messages),
        "temperature": 0,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_schema", "json_schema": {"name": "answer", "strict": True, "schema": schema}},
    }
    if urlparse(cfg.base_url).hostname in LOCAL_HOSTS:
        body["chat_template_kwargs"] = {"enable_thinking": False}  # llama.cpp; cloud APIs reject unknown fields
    headers = {"authorization": f"Bearer {cfg.api_key}"} if cfg.api_key else {}
    url = cfg.base_url.rstrip("/") + "/chat/completions"
    t0 = time.perf_counter()
    try:
        if client is None:
            with httpx.Client(timeout=cfg.timeout_ms / 1000) as c:
                r = c.post(url, json=body, headers=headers)
        else:
            r = client.post(url, json=body, headers=headers, timeout=cfg.timeout_ms / 1000)
    except httpx.TimeoutException:
        raise WorkerError("llm_unavailable", f"the model did not answer within {cfg.timeout_ms} ms") from None
    except httpx.HTTPError as e:
        raise WorkerError("llm_unavailable", f"can't reach the model: is it running? ({type(e).__name__})") from None
    ms = round((time.perf_counter() - t0) * 1000)
    if r.status_code >= 400:
        raise WorkerError("llm_unavailable", f"the model endpoint returned HTTP {r.status_code}")
    try:
        d = r.json()
        choice = d["choices"][0]
        raw = choice["message"].get("content") or ""
    except (ValueError, KeyError, IndexError, TypeError):
        raise WorkerError("llm_unavailable", "the model endpoint's reply is not an OpenAI-style completion") from None
    usage = d.get("usage") or {}
    if choice.get("finish_reason") == "length":
        raise LLMOutputError("reply truncated at the output limit")
    try:
        content = json.loads(raw)
    except json.JSONDecodeError:
        raise LLMOutputError("reply is not valid JSON") from None
    if not isinstance(content, dict):
        raise LLMOutputError("reply is not a JSON object")
    return LLMReply(content, raw, d.get("model") or cfg.model, usage.get("prompt_tokens"),
                    usage.get("completion_tokens"), ms)
