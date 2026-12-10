"""Year-review section writer + verifier."""

from __future__ import annotations

from ai.agent.schemas import ChatLLMConfig
from ai.llm import LLMReply
from ai.report.section import SectionRequest, bad_figures, remove_sentences, write_section

FACTS = {"results": [{"rows": [{"key": "Food delivery", "amount": "₹14,240.00", "amount_paise": 1424000, "count": 28},
                               {"key": "Rent", "amount": "₹3,00,000.00", "amount_paise": 30000000, "count": 12}],
                      "total": "₹3,14,240.00", "total_paise": 31424000, "change_pct": -16.6}]}
REQ = SectionRequest(tax_year="2025-26", key="spending", title="Where the money went", facts=FACTS,
                     llm=ChatLLMConfig(base_url="http://127.0.0.1:8090/v1", model="llm"))


class model:  # noqa: N801 (reads like a function in the tests)
    """A fake schema-constrained model: returns the given drafts in order and records each request."""

    def __init__(self, *texts: str):
        self.replies, self.calls = list(texts), []

    def __call__(self, cfg, messages, schema, max_tokens=400):
        self.calls.append(list(messages))
        return LLMReply({"markdown": self.replies.pop(0)}, "", "fake", 100, 50, 30)


def test_bad_figures_are_strict_and_cover_percentages():
    import json
    t = json.dumps(FACTS, ensure_ascii=False)
    assert bad_figures("Rent was ₹3,00,000.00 over 12 payments; spend fell 16.6%.", t) == []
    assert bad_figures("Food and rent together: ₹3,14,240.00.", t) == []  # a tool value itself
    assert bad_figures("Food plus rent came to ₹3,14,241.00.", t) == ["₹3,14,241.00"]
    assert bad_figures("Rent minus food: ₹2,85,760.00.", t) == ["₹2,85,760.00"]  # a difference: not a tool value
    assert bad_figures("Food delivery was 4.5% of spending.", t) == ["4.5%"]
    assert bad_figures("Spending fell 17%.", t) == []  # 16.6 rounded to a whole percent


def test_a_clean_draft_is_kept_as_is():
    chat = model("You spent ₹14,240.00 on food delivery across 28 orders.")
    out = write_section(REQ, chat)
    assert out["markdown"] == "You spent ₹14,240.00 on food delivery across 28 orders." and out["removed"] == []
    assert out["llm_calls"] == 1 and not out["repaired"]
    assert "FACTS:" in chat.calls[0][1]["content"] and "₹14,240.00" in chat.calls[0][1]["content"]


def test_a_wrong_figure_is_repaired_once():
    chat = model("Food delivery cost ₹14,420.00.", "Food delivery cost ₹14,240.00.")
    out = write_section(REQ, chat)
    assert out["markdown"] == "Food delivery cost ₹14,240.00." and out["repaired"] and out["llm_calls"] == 2
    assert "₹14,420.00" in chat.calls[1][-1]["content"]


def test_a_figure_still_wrong_after_the_repair_is_removed_with_its_sentence():
    draft = ("Rent was the biggest item at ₹3,00,000.00. Food delivery cost ₹15,000.00 over 30 orders.\n"
             "- Rent: ₹3,00,000.00\n- Shopping: ₹9,999.00")
    out = write_section(REQ, model(draft, draft))
    assert out["markdown"] == "Rent was the biggest item at ₹3,00,000.00.\n- Rent: ₹3,00,000.00"
    assert [r["figure"] for r in out["removed"]] == ["₹15,000.00", "₹9,999.00"]
    assert bad_figures(out["markdown"], __import__("json").dumps(FACTS, ensure_ascii=False)) == []


def test_everything_removed_leaves_a_neutral_line():
    out = write_section(REQ, model("You spent ₹1.00.", "You spent ₹2.00."))
    assert out["markdown"] == "Nothing to report here." and len(out["removed"]) == 1


def test_remove_sentences_keeps_structure():
    text, removed = remove_sentences("A ₹1.00. B fine.\n\n- C ₹2.00\n- D fine", ["₹1.00", "₹2.00"])
    assert text == "B fine.\n\n- D fine" and len(removed) == 2


def test_every_bare_number_is_checked_but_dates_years_and_section_ids_are_not():
    import json
    t = json.dumps({"results": [{"lots": 19, "times_usual": 4.1, "total": "₹100.00"}]})  # ₹ escaped as \u20b9 here
    assert bad_figures("You sold 19 lots; one charge was 4.1 times the usual.", t) == []
    assert bad_figures("You sold 20 lots.", t) == ["20"]
    assert bad_figures("It was 5.5 times the usual.", t) == ["5.5"]
    assert bad_figures("On February 7, 2026 and 7 Feb 2026 (2026-02-07, 07/02/2026), under section 112A and 80C.", t) == []
