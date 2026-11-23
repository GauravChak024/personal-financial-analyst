"""The HTTP surface: only Node may call it."""

from fastapi.testclient import TestClient

from ai.worker import app

client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)


def test_health():
    r = client.get("/health")
    assert r.status_code == 200 and r.json() == {"status": "ok"}


def test_only_node_may_call_the_worker():
    assert client.get("/health").status_code == 200
    assert client.get("/health", headers={"host": "evil.example:8701"}).status_code == 403
    assert client.get("/health", headers={"origin": "http://127.0.0.1:8701"}).status_code == 403
