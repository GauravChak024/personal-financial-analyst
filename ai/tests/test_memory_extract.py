"""Memory proposals with the LLM mocked."""

import json

from fastapi.testclient import TestClient

import ai.memory.extract as extract_module
from ai.errors import WorkerError
from ai.llm import LLMConfig, LLMOutputError, LLMReply
from ai.memory import chat_block, checks
from ai.memory.extract import SCHEMA, extract
from ai.memory.schemas import ExtractRequest, MemoryFact
from ai.worker import app

CFG = LLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm")


class FakeLLM:
    """Replies with the given answers in turn (dicts, or exceptions to raise); records every request."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls: list[dict] = []

    def __call__(self, cfg, messages, schema, max_tokens=400):
        self.calls.append({"messages": messages, "schema": schema})
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return LLMReply(a, json.dumps(a), "fake", 300, 30, 12)


def req(message: str, existing: list[MemoryFact] | None = None) -> ExtractRequest:
    return ExtractRequest(message=message, existing=existing or [], llm=CFG)


def test_a_stated_fact_is_proposed_and_the_model_sees_only_the_message():
    llm = FakeLLM({"proposals": [{"key": "salary_account", "fact": "Salary comes into the HDFC account",
                                  "source": "stated"}]})
    out = extract(req("HDFC is my salary account, my salary comes in there"), llm)
    assert out["proposals"] == [{"key": "salary_account", "fact": "Salary comes into the HDFC account",
                                 "source": "stated"}]
    assert out["llm"]["ms"] == 12
    sent = llm.calls[0]
    assert sent["schema"] is SCHEMA and SCHEMA["properties"]["proposals"]["maxItems"] == 2
    assert "HDFC is my salary account" in sent["messages"][1]["content"]
    assert "(none)" in sent["messages"][1]["content"]


def test_no_first_person_words_means_no_model_call():
    llm = FakeLLM()
    out = extract(req("How much was spent on Swiggy last month?"), llm)
    assert out["proposals"] == [] and llm.calls == []
    assert "first-person" in out["skipped"]


def test_code_checks_drop_invented_numbers_rewordings_known_facts_and_extras():
    known = [MemoryFact(key="city", fact="Lives in Pune")]
    llm = FakeLLM({"proposals": [
        {"key": "monthly_rent", "fact": "Pays rent of ₹30,000 a month", "source": "stated"},   # 30000 not said
        {"key": "city", "fact": "lives in pune.", "source": "stated"},                         # already known
        {"key": "goal", "fact": "Wants to retire early by investing in index funds", "source": "learned"},  # not said
        {"key": "favourite", "fact": "Rents a flat for 25k", "source": "stated"},             # key → other
        {"key": "tax_regime", "fact": "Uses the new tax regime", "source": "stated"},
        {"key": "dependents", "fact": "Supports my parents", "source": "stated"},             # over the limit of 2
    ]})
    out = extract(req("I rent a flat for 25k in Pune and I'm on the new tax regime. I also support my parents.", known), llm)
    assert out["proposals"] == [{"key": "other", "fact": "Rents a flat for 25k", "source": "stated"},
                                {"key": "tax_regime", "fact": "Uses the new tax regime", "source": "stated"}]
    reasons = {d["fact"]: d["reason"] for d in out["dropped"]}
    assert reasons["Pays rent of ₹30,000 a month"].startswith("number not in the message")
    assert reasons["lives in pune."] == "already known"
    assert reasons["Wants to retire early by investing in index funds"] == "not in the user's own words"
    assert reasons["Supports my parents"] == "more than 2"


def test_numbers_are_read_with_indian_units():
    assert checks.numbers("rent ₹25,000, bonus 1.5 lakh, loan 40L, 25k") >= {25000.0, 150000.0, 4000000.0, 25000.0}
    assert checks.grounded("Pays rent of ₹25,000 a month", "my rent is 25k") is None
    assert checks.grounded("Is 34 years old", "I'm 34") is None
    assert checks.grounded("Is in the 30–40 age band", "I'm 34") is not None


def test_bad_json_is_retried_once_then_gives_nothing():
    llm = FakeLLM(LLMOutputError("not JSON"), {"proposals": []})
    assert extract(req("I work at Infosys"), llm)["proposals"] == []
    assert len(llm.calls) == 2
    llm = FakeLLM(LLMOutputError("x"), LLMOutputError("y"))
    assert "not usable" in extract(req("I work at Infosys"), llm)["skipped"]


def test_chat_block_caps_and_texts():
    facts = [MemoryFact(key="other", fact=f"Fact {i} " + "x" * 90) for i in range(20)]
    block = chat_block.block(facts)
    assert block.startswith("What the user has told you")
    assert block.count("\n- ") == 8  # 8 × ~97 characters fit in 800
    assert chat_block.block([]) == ""
    assert chat_block.texts([MemoryFact(key="monthly_rent", fact="Pays ₹25,000 rent")]) == ["Pays ₹25,000 rent"]


def test_worker_route(monkeypatch):
    client = TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False)
    monkeypatch.setattr(extract_module, "chat_json", FakeLLM(
        {"proposals": [{"key": "employer", "fact": "Works at Infosys", "source": "stated"}]}))
    r = client.post("/memory/extract", json={"message": "I work at Infosys", "existing": [], "llm": CFG.model_dump()})
    assert r.status_code == 200
    assert r.json()["proposals"] == [{"key": "employer", "fact": "Works at Infosys", "source": "stated"}]

    def down(*_a, **_k):
        raise WorkerError("llm_unavailable", "can't reach the model endpoint")

    monkeypatch.setattr(extract_module, "chat_json", down)
    r = client.post("/memory/extract", json={"message": "I work at Infosys", "llm": CFG.model_dump()})
    assert r.status_code == 503 and r.json()["code"] == "llm_unavailable"
    assert client.post("/memory/extract", json={"message": ""}).status_code == 400
