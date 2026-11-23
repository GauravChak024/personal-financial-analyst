"""The OpenAI-compatible client, against a mocked HTTP transport (no real model in unit tests)."""

import json

import httpx
import pytest

from ai.errors import WorkerError
from ai.llm import LLMConfig, LLMOutputError, chat_json

SCHEMA = {"type": "object", "properties": {"a": {"type": "string"}}, "required": ["a"]}


def _client(handler):
    return httpx.Client(transport=httpx.MockTransport(handler))


def _ok(content: str, finish="stop"):
    return httpx.Response(200, json={"model": "m", "choices": [{"message": {"content": content},
                                                                "finish_reason": finish}],
                                     "usage": {"prompt_tokens": 10, "completion_tokens": 3}})


def test_local_request_turns_thinking_off_and_constrains_json():
    seen = {}

    def handler(req: httpx.Request):
        seen["url"] = str(req.url)
        seen["body"] = json.loads(req.content)
        seen["auth"] = req.headers.get("authorization")
        return _ok('{"a": "x"}')

    r = chat_json(LLMConfig(base_url="http://127.0.0.1:8090/v1/", model="llm"), [], SCHEMA, client=_client(handler))
    assert r.content == {"a": "x"} and r.prompt_tokens == 10 and r.completion_tokens == 3
    assert seen["url"] == "http://127.0.0.1:8090/v1/chat/completions"
    body = seen["body"]
    assert body["temperature"] == 0 and body["chat_template_kwargs"] == {"enable_thinking": False}
    assert body["response_format"]["json_schema"]["schema"] == SCHEMA
    assert seen["auth"] is None


def test_cloud_request_sends_key_and_no_llama_fields():
    seen = {}

    def handler(req: httpx.Request):
        seen["body"] = json.loads(req.content)
        seen["auth"] = req.headers.get("authorization")
        return _ok('{"a": "x"}')

    cfg = LLMConfig(base_url="https://api.example.com/v1", model="m", api_key="sk-test-123")
    chat_json(cfg, [], SCHEMA, client=_client(handler))
    assert "chat_template_kwargs" not in seen["body"] and seen["auth"] == "Bearer sk-test-123"
    assert "sk-test-123" not in repr(cfg)


@pytest.mark.parametrize("handler", [
    lambda req: (_ for _ in ()).throw(httpx.ConnectError("refused")),
    lambda req: (_ for _ in ()).throw(httpx.ReadTimeout("slow")),
    lambda req: httpx.Response(500, text="boom"),
    lambda req: httpx.Response(200, json={"unexpected": True}),
])
def test_endpoint_failures_are_llm_unavailable(handler):
    cfg = LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm", api_key="sk-secret")
    with pytest.raises(WorkerError) as e:
        chat_json(cfg, [], SCHEMA, client=_client(handler))
    assert e.value.code == "llm_unavailable" and "sk-secret" not in e.value.message


@pytest.mark.parametrize("reply", [_ok("not json"), _ok('{"a": "x"', finish="length"), _ok("[1, 2]")])
def test_unusable_replies_raise_output_error(reply):
    with pytest.raises(LLMOutputError):
        chat_json(LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm"), [], SCHEMA,
                  client=_client(lambda req: reply))
