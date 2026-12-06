"""The memory cases use known topics and are balanced."""

from ai.memory.keys import KEYS
from evals.memory.cases import CASES
from evals.memory.run import grade


def test_cases_are_well_formed():
    assert len({c.id for c in CASES}) == len(CASES) >= 20
    for c in CASES:
        assert set(c.keys) <= set(KEYS) and len(c.keys) <= 2
        assert all(k in KEYS for k, _ in c.existing)
    assert sum(1 for c in CASES if c.keys) >= 10 and sum(1 for c in CASES if not c.keys) >= 8


def test_grade():
    pos, neg = CASES[0], next(c for c in CASES if not c.keys)
    hit = {"proposals": [{"key": pos.keys[0], "fact": "x", "source": "stated"}], "dropped": []}
    assert grade(pos, hit)["ok"] and not grade(pos, {"proposals": []})["ok"]
    assert grade(neg, {"proposals": []})["ok"] and not grade(neg, hit)["ok"]
