"""The Docker setup must run the same models the same way as start.ps1, and must never expose the app or copy private files."""

import json

import yaml

from ai.config import ROOT

COMPOSE = yaml.safe_load((ROOT / "compose.yaml").read_text(encoding="utf-8"))["services"]
SERVERS = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))["servers"]


def test_models_run_with_the_arguments_from_the_settings():
    for name in ("llm", "embed", "rerank"):
        want = SERVERS[name]
        args = COMPOSE[name]["command"].split()
        assert args == ["-m", "/" + want["model"], "--host", "127.0.0.1", "--port", str(want["port"]), *want["args"]], name


def test_ports_are_published_on_this_machine_only():
    ports = [p for s in COMPOSE.values() for p in s.get("ports", [])]
    assert ports and all(p.startswith("127.0.0.1:") for p in ports)


def test_every_container_shares_the_one_network_and_is_locked_down():
    for name, s in COMPOSE.items():
        if name != "net":
            assert s["network_mode"] == "service:net" and s["read_only"] and s["cap_drop"] == ["ALL"], name


def test_only_named_paths_reach_an_image():
    lines = [x for x in (ROOT / ".dockerignore").read_text(encoding="utf-8").splitlines() if x and not x.startswith("#")]
    allowed = {x[1:] for x in lines if x.startswith("!")}
    assert lines[0] == "*"
    assert allowed == {"ai", "evals", "rules", "server", "tools/demo.py", "web", "docker/config.json", "config.example.json"}
