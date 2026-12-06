"""The topics a fact may have. Node keeps the same list in server/src/memory/facts.js."""

from __future__ import annotations

KEYS = ("tax_regime", "salary_account", "employer", "income_type", "monthly_rent", "home_loan", "age_band", "city",
        "dependents", "goal", "other")
MAX_FACT_CHARS = 160
MAX_PROPOSALS = 2
CHAT_MAX_FACTS = 12
CHAT_MAX_CHARS = 800
