"""The HTTP surface: routes, response shapes and the contract's error format. The LLM is mocked."""

import json

import pytest
from fastapi.testclient import TestClient

import ai.layout.infer as infer_module
from ai.llm import LLMReply
from ai.worker import app

client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)


def test_health():
    r = client.get("/health")
    assert r.status_code == 200 and r.json() == {"status": "ok"}


def test_extract(statements):
    r = client.post("/extract", json={"path": str(statements / "hdfc_cc_fy2025-26.csv")})
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"kind", "file_sha256", "sheets", "warnings", "document_amounts_paise"}
    assert set(body["sheets"][0]) == {"name", "rows", "header_guess", "fingerprint"}


def test_errors_use_the_contract_shape(tmp_path):
    r = client.post("/extract", json={"path": str(tmp_path / "missing.pdf")})
    assert r.status_code == 404 and r.json() == {"error": "no such file", "code": "not_found"}
    f = tmp_path / "x.png"
    f.write_bytes(b"\x89PNG\r\n\x1a\n")
    r = client.post("/extract", json={"path": str(f)})
    assert r.status_code == 415 and r.json()["code"] == "unsupported_file"


def test_bad_request_never_echoes_secrets():
    r = client.post("/extract", json={"nonsense": "hunter2"})
    assert r.status_code == 400 and r.json()["code"] == "bad_request" and "hunter2" not in r.text
    r = client.post("/infer-layout", json={"rows": "x", "header_guess": 0,
                                           "llm": {"base_url": "u", "model": "m", "api_key": "sk-secret"}})
    assert r.status_code == 400 and "sk-secret" not in r.text


def test_infer_layout(statements, monkeypatch):
    rows = client.post("/extract", json={"path": str(statements / "hdfc_cc_fy2025-26.csv")}).json()["sheets"][0]
    answer = {"date_column": "Date", "narration_column": "Transaction Details",
              "amount_style": "amount_with_dr_cr_suffix", "debit_column": None, "credit_column": None,
              "amount_column": "Amount (in Rs.)", "balance_column": None}
    monkeypatch.setattr(infer_module, "chat_json",
                        lambda cfg, msgs, schema: LLMReply(answer, json.dumps(answer), "llm", 900, 50, 1200))
    r = client.post("/infer-layout", json={"rows": rows["rows"][:30], "header_guess": rows["header_guess"],
                                           "llm": {"base_url": "http://127.0.0.1:8090/v1", "model": "llm",
                                                   "api_key": None, "timeout_ms": 120000}})
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"llm", "masked_sample", "notes", "profile"}
    assert body["profile"]["date_format"] == "%d/%m/%Y" and body["profile"]["header_line"] == 2
    assert body["llm"] == {"model": "llm", "prompt_tokens": 900, "completion_tokens": 50, "ms": 1200}


@pytest.mark.parametrize("code,status", [("llm_unavailable", 503), ("invalid_profile", 422)])
def test_infer_errors(monkeypatch, code, status):
    from ai.errors import WorkerError

    def fail(*a, **k):
        raise WorkerError(code, "x")

    monkeypatch.setattr(infer_module, "chat_json", fail)
    rows = [["Date", "Details", "Amount"], ["01/04/2025", "SHOP", "10.00 Dr"]]
    r = client.post("/infer-layout", json={"rows": rows, "header_guess": 0,
                                           "llm": {"base_url": "http://127.0.0.1:8090/v1", "model": "llm"}})
    assert r.status_code == status and r.json()["code"] == code


def test_only_node_may_call_the_worker():
    assert client.get("/health").status_code == 200
    assert client.get("/health", headers={"host": "evil.example:8701"}).status_code == 403
    assert client.post("/extract", json={"path": "x.csv"}, headers={"origin": "http://127.0.0.1:8701"}).status_code == 403
