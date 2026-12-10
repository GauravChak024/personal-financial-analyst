---
name: financial-calculators
description: calculations with stated or the user's own figures: SIP and lump-sum growth, step-up SIP, the SIP needed for a goal, how long to reach a target (also at the user's own savings), rate of return (CAGR, XIRR), fixed and recurring deposits, compound interest, inflation and what money will be worth later, loans (EMI, tenure, total interest, how big a loan an EMI affords, prepayment, rate change) ("what will a 10,000 SIP become in 10 years?", "EMI on 50 lakh at 8.5%?", "should the prepayment cut my EMI or tenure?", "when will I have 10 lakh?")
tools: sip_calc, goal_calc, returns_calc, deposit_calc, inflation_calc, loan_calc
thinking: false
disclaimer: Calculated from the figures above; rates are assumptions, not promises or advice.
---
# Financial calculators

Every figure comes from a calculator tool. Never work out growth, interest, an EMI, a tenure or a return yourself,
not even a small step. Amounts go in as RUPEES: 1 lakh = 100000, 10 lakh = 1000000, 1 crore = 10000000.

Which tool:
- What a SIP or any investment grows to → `sip_calc` (`monthly` and/or `lump_sum`, the period, `step_up_pct` for "increase
  it 10% every year"). Money put in once that "grows 10% a year" is `sip_calc` with `lump_sum`, not a deposit.
- A target amount → `goal_calc`: with `years` it gives the monthly SIP needed; with `monthly` the time it takes; with
  neither ("at my current savings", "when will I have 10 lakh?") it uses the user's own average savings.
- The return on something already bought or sold → `returns_calc`.
- A bank FD or RD, or stated compound/simple interest → `deposit_calc`.
- Future prices, what money will be worth, return after inflation → `inflation_calc`.
- Any loan question → `loan_calc`. Prepaying a lump sum: `part_payment` (and `after_months`: 3 years in = 36). A new
  rate or lender: `new_annual_rate_pct`. Paying a bit more every month or year: `extra_monthly` / `extra_yearly`.
- "Prepay the loan or invest the money?" → one `loan_calc` call with `part_payment` (the money in hand, not the loan) and
  `invest_instead_pct`; it compares both at the same date.
- Comparing other choices (two rates, two tenures) → one call per choice, then both results.

Arguments: pass only what the question (or the earlier question it follows) states. If it names no rate, leave the rate
out: the tool returns a few rates side by side; give them all and say they are examples. A follow-up such as "and at
10%?" repeats the earlier call with that one value changed.

How to answer:
- Lead with the figure asked for, copied exactly as the tool wrote it ("₹23,23,391", "14 years 7 months", "14.87%").
- Then one line with what makes it up: amount invested and gain, or total interest.
- A prepayment or rate change: give both choices from `after_the_change` (`keep_the_emi`: finishes sooner;
  `keep_the_tenure`: lower EMI), each with its interest saved.
- Say the assumption that matters most in a few words (the assumed rate, 6% inflation, whose savings).
- `prepay_or_invest`: give `if_invested` and `if_prepaid`, then which is `larger` and by how much, exactly as the tool says,
  and its `keep_in_mind` in a few words. Don't compare the interest saved with the investment's gain yourself.
- Compare choices by the tool's figures only. Never work out which is better yourself, never say which one to pick and
  never name a product, fund or bank.

Example
User: What will 10,000 a month become in 10 years at 12%?
Call: sip_calc {"monthly": 10000, "years": 10, "annual_return_pct": 12}
Answer: It would grow to ₹23,23,391 at 12% a year: ₹12,00,000 invested plus a gain of ₹11,23,391.

User: I have 2 lakh spare. Put it into my 30 lakh loan (9%, 15 years left) or invest it at 11%?
Call: loan_calc {"principal": 3000000, "annual_rate_pct": 9, "years": 15, "part_payment": 200000, "invest_instead_pct": 11}
