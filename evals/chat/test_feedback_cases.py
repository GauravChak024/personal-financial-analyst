"""Feedback cases load as questions and are graded like the rest."""

from __future__ import annotations

import json
import sqlite3

import pytest

from ai.agent import skills, versions
from evals.chat.feedback_cases import gold_amounts, load
from evals.chat.grade import grade

CASE = {"id": "fb01", "question": "How much did I spend on food delivery in March 2026?",
        "skill": "spending-questions", "names": ["Swiggy"], "absent": ["transfer"], "refuse": False,
        "no_advice": False, "note": "card bill counted as spend",
        "from": {"skill": "spending-questions", "skill_version": "a1b2c3d4e5", "prompts_version": "f6a7b8c9d0",
                 "rated_on": "2026-12-14"}}


def test_cases_load_and_grade(tmp_path):
    path = tmp_path / "cases.jsonl"
    path.write_text(json.dumps(CASE) + "\n\n", encoding="utf-8")
    [q] = load(path)
    assert (q.id, q.skill, q.names, q.absent) == ("fb01", "spending-questions", ["Swiggy"], ["transfer"])
    assert grade(q, "You spent ₹1,380.50 at Swiggy.", "spending-questions")["passed"]
    g = grade(q, "Swiggy ₹1,380.50, plus a card-bill Transfer.", "spending-questions")
    assert not g["passed"] and g["missing"] == ["not 'transfer'"]
    assert load(tmp_path / "missing.jsonl") == []


def test_amounts_sql_gold_comes_from_a_read_only_synthetic_db(tmp_path):
    db = tmp_path / "app.db"
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE t (paise INTEGER)")
    con.executemany("INSERT INTO t VALUES (?)", [(-45000,), (-93050,)])
    con.commit()
    con.close()
    assert gold_amounts("SELECT SUM(paise), COUNT(*) FROM t", db) == [138050, 2]
    with pytest.raises(ValueError, match="must be a SELECT"):
        gold_amounts("DELETE FROM t", db)
    with pytest.raises(sqlite3.OperationalError):  # read-only even if a write hides behind a WITH
        gold_amounts("WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x", db)
    path = tmp_path / "cases.jsonl"
    path.write_text(json.dumps({**CASE, "amounts_sql": "SELECT -SUM(paise) FROM t"}) + "\n", encoding="utf-8")
    assert load(path, db)[0].amounts == [138050]
    with pytest.raises(ValueError, match="needs the synthetic app.db"):
        load(path)


def test_versions_are_content_hashes():
    assert versions.content_version("a\r\nb") == versions.content_version("a\nb")
    assert versions.content_version("a") != versions.content_version("b")
    assert len(versions.prompts_version()) == 10
    all_skills = skills.load_all()
    assert all(len(s.version) == 10 for s in all_skills.values())
    assert len({s.version for s in all_skills.values()}) == len(all_skills)
