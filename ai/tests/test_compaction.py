"""Compaction: figures copied by code, a gist with a number dropped, the summary block in the system prompt."""

from __future__ import annotations

import asyncio

from ai.agent import compaction
from ai.agent.compact_service import CompactRequest, compact_conversation
from ai.agent.llm_stream import AssistantTurn
from ai.agent.schemas import ChatLLMConfig
from ai.llm import LLMReply
from ai.tests.test_agent_chat import FakeStream, FakeTools, call, collect, request, route_to, run, tool_turn

LLM = ChatLLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm", context_length=4096)


def big_answer(text: str, tokens: int) -> AssistantTurn:
    return AssistantTurn(content=text, model="fake", prompt_tokens=tokens, completion_tokens=20, total_ms=100)


def ask(conv: str, q: str, reply: str, tokens: int = 500, with_tool: bool = True, backed: bool = True):
    """One question. backed: the fake tool returns the reply's figures (so the number check passes them); else they
    are flagged. The same reply is scripted twice, for the repair round-trip when they are flagged."""
    turns = ([tool_turn(call())] if with_tool else []) + [big_answer(reply, tokens), big_answer(reply, tokens)]
    stream = FakeStream(*turns)
    box = FakeTools({"evidence_id": "e_1", "total": "₹12,345.00", "figures": compaction.figures(reply) if backed else []})
    return run(collect(request(q, conv=conv), stream, route_to("spending-questions"), box)), stream


def fake_gists(gists: dict[int, str], threads=()):
    def chat(cfg, messages, schema, max_tokens=400):
        return LLMReply({"turns": [{"n": n, "gist": g} for n, g in gists.items()], "open_threads": list(threads)},
                        "", "fake", 100, 30, 40)
    return chat


def test_figures_are_copied_exactly():
    text = "You spent ₹12,345.00 on 23 transactions, 12.5% more than ₹1.2 lakh; March 2026 had 4 orders."
    assert compaction.figures(text) == ["₹12,345.00", "23 transactions", "12.5%", "₹1.2 lakh", "4 orders"]


def qa(n: int) -> list[dict]:
    return [m for i in range(n) for m in ({"role": "user", "content": f"q{i}"}, {"role": "assistant", "content": "a"})]


def test_need_follows_the_model_budget_and_folds_in_batches():
    ten, eight = qa(10), qa(8)                                           # window 6: 4 and 2 questions beyond it
    assert compaction.need(ten, None, 2400, 4096, 0.6) is None          # 2,400 < 2,457
    assert compaction.need(ten, None, 2500, 4096, 0.6) == ("fold", "2500 tokens ≥ 2457 (60% of 4096)")
    assert compaction.need(ten, None, 2500, 200_000, 0.6) is None       # a 200K model compacts much later
    assert compaction.need(eight, None, 99_999, 4096, 0.6) is None      # 2 waiting: they already show as code lines
    old = {"compacted": 30, "open_threads": [],
           "turns": [{"n": i, "question": "q" * 150, "figures": [], "evidence_ids": [], "gist": "g"} for i in range(1, 31)]}
    assert compaction.need(eight, old, 99_999, 4096, 0.6)[0] == "trim"  # type: ignore[index]
    trimmed, n = compaction.trim(old)
    assert n == 10 and trimmed["turns"][0] == {"n": 1, "question": "q" * 80, "figures": [], "evidence_ids": [], "gist": "",
                                               "trimmed": True} and trimmed["turns"][10]["gist"] == "g"
    assert compaction.need(eight, trimmed, 99_999, 4096, 0.6) is None   # nothing left to trim: no work every turn
    assert compaction.block(trimmed).splitlines()[1] == "Q1: " + "q" * 80
    assert (compaction.need(qa(41), None, None, 65_536, 0.6) or ("", ""))[1].startswith("41 questions")


def test_fold_keeps_numbers_from_code_and_drops_a_gist_with_a_number():
    msgs = []
    for i in range(1, 7):
        msgs += [{"role": "user", "content": f"Food delivery in month {i}?"},
                 {"role": "tool", "tool_call_id": "t", "content": f'{{"summary": "s", "evidence_id": "e_{i}"}}'},
                 {"role": "assistant", "content": f"You spent ₹{i},000.00 on food delivery. That is fine."}]
    gist = lambda entries: ({1: "Asked about food delivery spend; total given.", 2: "Spent ₹9,999 on food."},  # noqa: E731
                            ["Compare with last year", "Check ₹5 fee"])
    summary, kept, info = compaction.fold(None, msgs, keep_last=4, gist_fn=gist)
    assert summary["compacted"] == 2 and len(kept) == 12 and kept[0]["content"] == "Food delivery in month 3?"
    e1, e2 = summary["turns"]
    assert e1 == {"n": 1, "question": "Food delivery in month 1?", "figures": ["₹1,000.00"], "evidence_ids": ["e_1"],
                  "gist": "Asked about food delivery spend; total given."}
    assert e2["gist"] == "You spent ₹2,000.00 on food delivery." and e2["figures"] == ["₹2,000.00"]  # model gist had a number
    assert summary["open_threads"] == ["Compare with last year"] and info["gist"] == "model (1/2 used)"
    block = compaction.block(summary)
    assert "Q1: Food delivery in month 1? → Asked about food delivery spend; total given. | figures: ₹1,000.00 [e_1]" in block
    again, _, _ = compaction.fold(summary, kept, keep_last=2)  # numbering continues; a failing/absent gist is code-only
    assert [e["n"] for e in again["turns"]] == [1, 2, 3, 4] and again["compacted"] == 4


def test_compact_route_folds_over_budget_and_the_next_answer_uses_the_summary():
    for i in range(1, 11):
        ask("c9", f"Question {i} about food delivery?", f"Answer {i}: ₹{i}1,111.00 in all.", tokens=1000 + i * 300)
    res = asyncio.run(compact_conversation(CompactRequest(conversation_id="c9", llm=LLM),
                                           chat_json=fake_gists({1: "Asked about food delivery."})))
    assert (res["tokens"], res["budget"]) == (4020, 2457)  # the server's count of the last call vs 60% of 4,096
    assert res["compacted"] is True and res["turns_folded"] == 4 and res["verbatim_questions"] == 10
    # the next question: the summary is in the system prompt, and repeating an old figure passes the number check
    events, stream = ask("c9", "What did you say for question 1?", "For question 1 I said ₹11,111.00.", with_tool=False)
    system = stream.requests[0]["messages"][0]["content"]
    assert "Q1: Question 1 about food delivery? → Asked about food delivery. | figures: ₹11,111.00" in system
    assert "Q2: Question 2 about food delivery? → Answer 2: ₹21,111.00 in all." in system
    assert [m["content"] for m in stream.requests[0]["messages"][1:] if m["role"] == "user"][0] == "Question 6 about food delivery?"
    assert events[-1]["answer"] == "For question 1 I said ₹11,111.00." and "unverified_numbers" not in events[-1]


def test_compact_route_under_budget_does_nothing():
    for i in range(10):
        ask("c8", f"q{i}", f"a{i} ₹1.00", tokens=100)
    res = asyncio.run(compact_conversation(CompactRequest(conversation_id="c8", llm=LLM)))
    assert res["compacted"] is False and res["reason"].startswith("under budget")
    assert asyncio.run(compact_conversation(CompactRequest(conversation_id="nope", llm=LLM)))["reason"] == "no such conversation"


def test_compact_skips_when_the_conversation_moved_on(monkeypatch):
    for i in range(10):
        ask("c7", f"q{i}", f"a{i} ₹1.00", tokens=3000)

    def gist_while_a_chat_lands(cfg, messages, schema, max_tokens=400):
        ask("c7", "a new question meanwhile", "₹2.00", tokens=3000)  # writes the checkpoint mid-compaction
        return LLMReply({"turns": [], "open_threads": []}, "", "fake", 1, 1, 1)

    res = asyncio.run(compact_conversation(CompactRequest(conversation_id="c7", llm=LLM),
                                           chat_json=gist_while_a_chat_lands))
    assert res["compacted"] is False and "moved on" in res["reason"]


def test_past_max_verbatim_the_oldest_are_folded_by_code_at_the_end_of_a_turn(monkeypatch):
    monkeypatch.setattr(compaction, "MAX_VERBATIM", 7)
    for i in range(1, 9):  # the 8th answer pushes past 7: q1, q2 are folded by code (6 stay verbatim)
        ask("c6", f"q{i}", f"a{i} ₹{i}.00", tokens=100)
    _, stream = ask("c6", "q9", "a9", with_tool=False)
    system = stream.requests[0]["messages"][0]["content"]
    assert "Q1: q1 → a1 ₹1.00 | figures: ₹1.00" in system and "Q3: q3" in system  # q3: a code line from the view
    assert [m["content"] for m in stream.requests[0]["messages"] if m["role"] == "user"][0] == "q4"
    snap = asyncio.run(compact_conversation(CompactRequest(conversation_id="c6", llm=LLM)))
    assert snap["verbatim_questions"] == 7  # q3–q9 in the checkpoint: q1, q2 live in the summary


def test_the_model_sees_the_last_six_questions_verbatim_and_older_ones_as_lines():
    for i in range(1, 9):
        ask("c5", f"q{i}", f"a{i}: ₹{i},000.00.", tokens=100)
    _, stream = ask("c5", "What did you say for q1?", "For q1 I said ₹1,000.00.", with_tool=False)
    req = stream.requests[0]
    # six questions verbatim, the current one included (the same window as before compaction existed)
    assert [m["content"] for m in req["messages"] if m["role"] == "user"] == ["q4", "q5", "q6", "q7", "q8", "What did you say for q1?"]
    system = req["messages"][0]["content"]
    assert "Q1: q1 → a1: ₹1,000.00. | figures: ₹1,000.00 [e_1]" in system and "Q3: q3" in system and "Q4:" not in system


def test_a_figure_the_number_check_flagged_never_enters_a_summary():
    ask("c4", "q1", "It was ₹77,777.00.", tokens=100, backed=False)  # not in the tool result: flagged
    for i in range(2, 8):
        ask("c4", f"q{i}", "₹12,345.00", tokens=100)
    _, stream = ask("c4", "And q1 again?", "You said ₹77,777.00.", with_tool=False)
    system = stream.requests[0]["messages"][0]["content"]
    assert "Q1: q1 → It was ₹77,777.00. [e_1]" in system  # the line has the text, but no figures entry
    assert "figures: ₹77,777.00" not in system
