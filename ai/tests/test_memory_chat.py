"""Confirmed memory facts in a chat run."""

from __future__ import annotations

from ai.agent import numbers, prompts, skills
from ai.memory.schemas import MemoryFact
from ai.tests.test_agent_chat import (FakeStream, agent_db, answer, call, collect, request,  # noqa: F401 (fixture)
                                      route_to, run, tool_turn)

RENT = MemoryFact(key="monthly_rent", fact="Pays rent of ₹25,000 a month")
SALARY = MemoryFact(key="salary_account", fact="Salary comes into the HDFC account")


def test_the_system_prompt_carries_the_facts_after_the_skill():
    skill = skills.load_all()["spending-questions"]
    text = prompts.system(skill, "2026-03-31", 6, True, [SALARY, RENT])
    assert text.index(skill.body) < text.index("What the user has told you") < text.index("Today is")
    assert "- Salary comes into the HDFC account\n- Pays rent of ₹25,000 a month" in text
    assert prompts.system(skill, "2026-03-31", 6, True) == prompts.system(skill, "2026-03-31", 6, True, [])
    assert "What the user has told you" not in prompts.system(skill, "2026-03-31", 6, True)


def test_number_check_accepts_amounts_from_confirmed_facts_only():
    tools = ['{"total": "₹12,345.00"}']
    said = "Your food spend was ₹12,345.00, about half your ₹25,000 rent."
    assert numbers.unverified(said, tools, "food spend?") == ["₹25,000"]
    assert numbers.unverified(said, tools, "food spend?", [RENT.fact]) == []
    assert numbers.unverified("Rent was ₹30,000.", tools, "rent?", [RENT.fact]) == ["₹30,000"]


def test_a_chat_run_uses_the_facts_and_passes_their_amounts():
    stream = FakeStream(tool_turn(call()), answer("You spent ₹12,345.00 on food, under half your ₹25,000 rent."))
    events = run(collect(request(memory=[SALARY, RENT]), stream, route_to("spending-questions")))
    system = stream.requests[0]["messages"][0]["content"]
    assert "Salary comes into the HDFC account" in system
    final = events[-1]
    assert final["type"] == "final" and "unverified_numbers" not in final


def test_without_facts_the_same_amount_is_repaired():
    stream = FakeStream(tool_turn(call()), answer("₹12,345.00, under half your ₹25,000 rent."),
                        answer("You spent ₹12,345.00 on food."))
    events = run(collect(request(), stream, route_to("spending-questions")))
    assert events[-1]["answer"] == "You spent ₹12,345.00 on food."
    assert "₹25,000" in stream.requests[2]["messages"][-1]["content"]
