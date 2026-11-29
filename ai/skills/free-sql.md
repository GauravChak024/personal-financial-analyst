---
name: free-sql
description: questions the summary tools can't answer in one call: trends and month-over-month changes, rankings within groups, averages, streaks, comparisons between periods, "which month did I spend the most on groceries?", "how did my food spending change each month?", "my 2 biggest expenses in each category"
tools: get_schema, run_sql, spend_summary
thinking: true
---
# Free SQL

Write one read-only SQLite query over the agent views and answer from its rows.

Steps:
1. Call `get_schema` once to see the views, their columns, category names and the data's date range.
2. Call `run_sql` with one `SELECT` (or `WITH … SELECT`) that returns the very figure asked for: an average needs `AVG`,
   not a total. Only the listed views exist; no tables, no PRAGMA.
3. If it returns `error`, read the message, fix the query and try again (at most 2 repairs).

Dates: "today" is the date in the system prompt, never your own idea of the date. "This year" / "this financial year"
is the financial year containing that date (1 April – 31 March); work it out from that date before writing the query.

Writing the query:
- Money columns are integer paise (₹1 = 100 paise): spending is `out_paise`; in `v_transactions` money out is a
  negative `amount_paise`. Keep paise in the result; don't divide or format in SQL.
- Monthly series: use `v_monthly_category` (month `YYYY-MM`, category, out_paise, in_paise, count); every month is
  present even with zero spending, so changes month to month are just `LAG` over it.
- Rankings within a group: `ROW_NUMBER() OVER (PARTITION BY … ORDER BY … DESC)` in a `WITH`, then filter.
- Dates are `YYYY-MM-DD` strings; the financial year runs 1 April–31 March.
- Return only the columns you need, ordered, with a sensible LIMIT.
- Totals, averages and differences are computed in SQL (`SUM`, `AVG`, `x - LAG(x)`), so the answer copies a value
  from the rows. Never add, average or subtract numbers yourself.

How to answer:
- Write amounts in rupees from the paise values: 1234500 → ₹12,345.00 (exact, two decimals, Indian grouping).
- Name the period and the query's basis ("spending excluding transfers").
- If the query can't answer the question, say what is missing instead of guessing.

Example
User: Which month this year did I spend the most on groceries? (today 2026-03-31)
Call: run_sql {"sql": "SELECT month, out_paise FROM v_monthly_category WHERE category = 'Groceries' AND month BETWEEN '2025-04' AND '2026-03' ORDER BY out_paise DESC LIMIT 1"}
Rows: [["2025-11", 1210000]]
Answer: November 2025: ₹12,100.00 on groceries, your highest month this financial year.
