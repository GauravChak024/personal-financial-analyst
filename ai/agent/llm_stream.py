"""One streamed model call with tools. Also measures it: time to first token, total time, tokens, cache reuse."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from urllib.parse import urlparse

import httpx

from ai.agent.schemas import AgentError
from ai.llm import LOCAL_HOSTS, LLMConfig, disarmed

FAST_MAX_TOKENS = 1024
THINK_MAX_TOKENS = 8192


@dataclass
class AssistantTurn:
    content: str = ""
    tool_calls: list[dict] = field(default_factory=list)  # OpenAI format, arguments as JSON strings
    finish_reason: str | None = None
    model: str | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    cache_tokens: int | None = None
    reasoning_chars: int = 0
    ttft_ms: int | None = None
    total_ms: int = 0

    def message(self) -> dict:
        msg: dict = {"role": "assistant", "content": self.content}
        if self.tool_calls:
            msg["tool_calls"] = self.tool_calls
        return msg


def is_local(cfg: LLMConfig) -> bool:
    return urlparse(cfg.base_url).hostname in LOCAL_HOSTS


def body(cfg: LLMConfig, messages: list[dict], tools: list[dict] | None, tool_choice: str, thinking: bool) -> dict:
    b: dict = {"model": cfg.model, "messages": disarmed(messages), "stream": True, "stream_options": {"include_usage": True},
               "max_tokens": THINK_MAX_TOKENS if thinking else FAST_MAX_TOKENS}
    if is_local(cfg):
        b["chat_template_kwargs"] = {"enable_thinking": thinking}
        b.update({"temperature": 0.6, "top_p": 0.95, "top_k": 20} if thinking else {"temperature": 0})
    else:
        b["temperature"] = 0
    if tools:
        b["tools"] = tools
        b["tool_choice"] = tool_choice
    return b


async def stream_chat(cfg: LLMConfig, messages: list[dict], *, tools: list[dict] | None = None,
                      tool_choice: str = "auto", thinking: bool = False, timeout_s: float | None = None,
                      on_token: Callable[[str], None] | None = None) -> AssistantTurn:
    headers = {"authorization": f"Bearer {cfg.api_key}"} if cfg.api_key else {}
    timeout = timeout_s if timeout_s is not None else cfg.timeout_ms / 1000
    out = AssistantTurn()
    calls: dict[int, dict] = {}
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=5)) as client:
            async with client.stream("POST", cfg.base_url.rstrip("/") + "/chat/completions",
                                     json=body(cfg, messages, tools, tool_choice, thinking), headers=headers) as r:
                if r.status_code >= 400:
                    await r.aread()
                    raise AgentError("llm_unavailable", f"the model endpoint returned HTTP {r.status_code}")
                async for line in r.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    data = line[6:].strip()
                    if data == "[DONE]":
                        break
                    _absorb(json.loads(data), out, calls, t0, on_token)
    except httpx.TimeoutException:
        raise AgentError("llm_unavailable", f"the model did not answer within {timeout:.0f} s") from None
    except httpx.HTTPError as e:
        raise AgentError("llm_unavailable", f"can't reach the model endpoint ({type(e).__name__})") from None
    except json.JSONDecodeError:
        raise AgentError("llm_unavailable", "the model endpoint sent a malformed stream") from None
    out.tool_calls = [calls[i] for i in sorted(calls)]
    out.total_ms = round((time.perf_counter() - t0) * 1000)
    return out


def _absorb(chunk: dict, out: AssistantTurn, calls: dict[int, dict], t0: float,
            on_token: Callable[[str], None] | None) -> None:
    out.model = chunk.get("model") or out.model
    usage = chunk.get("usage") or {}
    if usage:
        out.prompt_tokens = usage.get("prompt_tokens")
        out.completion_tokens = usage.get("completion_tokens")
        out.cache_tokens = (usage.get("prompt_tokens_details") or {}).get("cached_tokens")
    timings = chunk.get("timings") or {}
    if "cache_n" in timings:
        out.cache_tokens = timings["cache_n"]
    for choice in chunk.get("choices") or []:
        delta = choice.get("delta") or {}
        if out.ttft_ms is None and (delta.get("content") or delta.get("tool_calls") or delta.get("reasoning_content")):
            out.ttft_ms = round((time.perf_counter() - t0) * 1000)
        if delta.get("reasoning_content"):
            out.reasoning_chars += len(delta["reasoning_content"])
        if delta.get("content"):
            out.content += delta["content"]
            if on_token:
                on_token(delta["content"])
        for tc in delta.get("tool_calls") or []:
            slot = calls.setdefault(tc.get("index", 0), {"id": "", "type": "function",
                                                         "function": {"name": "", "arguments": ""}})
            slot["id"] = tc.get("id") or slot["id"]
            fn = tc.get("function") or {}
            slot["function"]["name"] += fn.get("name") or ""
            slot["function"]["arguments"] += fn.get("arguments") or ""
        if choice.get("finish_reason"):
            out.finish_reason = choice["finish_reason"]
