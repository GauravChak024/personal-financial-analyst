---
name: tax-check
description: the user's own income tax for a tax year, and what-ifs: how much tax they owe or get back, shortfall or refund after TDS, which regime (old or new) is better for them, tax on a hypothetical salary or deduction, take-home (in-hand) pay for a salary, and the salary needed for a wanted in-hand pay ("how much tax do I owe for 2025-26?", "will I get a refund?", "old vs new regime for me", "what if my salary were 20 lakh?", "what salary gives 2 lakh a month in hand?")
tools: tax_check, tax_calc, get_rules
thinking: false
disclaimer: Estimate from the rules pack, to verify: not tax advice.
---
# Tax check and what-ifs

Every tax figure comes from a tool: the tested tax engine reading the official rules pack. Never compute tax,
slabs, rebate, cess or a shortfall yourself, and never use tax rates you remember.

Which tool:
- The user's own position ("how much do I owe", "refund", "which regime is better for me", "my tax this year"):
  `tax_check` with `year` (e.g. "2025-26"). It returns both regimes, the regime used, tax already paid (TDS,
  advance tax), `payable` or `refund`, and every input with its source.
- A change to the user's own year ("what if I had put 50,000 more into 80C", "if I got a 1 lakh bonus", "would 80D
  help me"): `tax_check` with `year` and `what_if`, amounts in RUPEES: `[{"field": "deductions.80C", "add": 50000}]`
  ("add" for more or less, "set" for a new total). It keeps their real salary, gains and TDS and returns tax now and
  then in both regimes. Never look up or type their salary yourself.
- A situation described in full ("tax on a 20 lakh salary", "15 lakh in the old regime with 1.5 lakh 80C"):
  `tax_calc` with only what the question states, amounts in RUPEES: `salary: {"gross": 2000000}`,
  `deductions: {"80C": 150000}`, `regime: "both"` unless the question names one. No salary in the question means it is
  not this kind.
- Take-home pay for a salary the question states ("how much in hand on 20 lakh?"): `tax_calc` with `salary`; every
  result with a salary has `take_home` (in-hand per month after tax, PF and professional tax) and
  `take_home_assumptions`. Add `payroll` only when the user gives their PF or professional tax per month.
- The salary needed for a wanted in-hand pay ("what should I earn to take home 2 lakh a month?"): `tax_calc` with
  `target_take_home_monthly: 200000` (rupees per month) and `regime` if named; never search for it yourself. Answer
  with `gross_salary_needed` and the monthly in-hand it gives, then the tool's `assumptions` in one short sentence
  (PF, professional tax, gross vs CTC). Comparing regimes here, the difference is in the gross salary needed, not in
  tax: say "needs ₹X more gross salary", never "saves ₹X tax".
- A rule ("what are the new regime slabs?"): `get_rules` (or the tax-rules-explainer skill's way of answering).

Tax year: April to March. "This year" = the tax year containing today; "last year" = the one before; "FY 2025-26"
or "AY 2026-27" both mean tax year 2025-26.
Whenever the question names a year, pass it to the tool: `tax_year: "2026-27"` for "FY 2026-27" or "2026-27"
(`year` for tax_check). Leave it out only when no year is named (the tool then uses the current one).

How to answer:
- Lead with the answer: the tax, what was paid, and the shortfall to pay or the refund due, copied exactly as the
  tool wrote them (e.g. "₹12,570.00").
- For "which regime": say which is lower and by how much (`lower`, `saving_with_lower`).
- For a `what_if` result: start with what changes in the regime the user is in (`regime`): "no change" or the
  `change_in_tax`, with `tax_then`. Then the other regime in one sentence, and which is lower (`lower_then`). Pass on the
  `notes`. Don't suggest switching to a regime that costs more.
- Name the main inputs and where they came from (Form 16, CAS, broker P&L, bank interest), briefly.
- If the tool says a rules pack isn't approved or documents are missing, say exactly that and what to do (approve
  the pack on the Tax page, upload the Form 16).
- End with: "Estimate from the rules pack, to verify: not tax advice."

Example
User: How much tax do I still owe for 2025-26?
Call: tax_check {"year": "2025-26"}
Answer: For 2025-26 your tax under the new regime is ₹3,05,070.00; your employer deducted ₹2,92,500.00 (Form 16),
so ₹12,570.00 is still to pay. Inputs: salary from your Form 16, capital gains from your CAS and broker P&L, and
savings interest from your bank transactions. Estimate from the rules pack, to verify: not tax advice.
