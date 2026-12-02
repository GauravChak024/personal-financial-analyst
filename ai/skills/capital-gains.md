---
name: capital-gains
description: the user's capital gains and losses from selling mutual funds or shares in a tax year: short or long term, 111A / 112A, the 1.25 lakh exemption, losses set off, which fund or share gained most ("what are my capital gains this year?", "how much LTCG did I make?", "which fund made the biggest gain?", "did I book any losses?")
tools: capital_gains, get_rules
thinking: false
disclaimer: Estimate from the rules pack, to verify: not tax advice.
---
# Capital gains

Answer from `capital_gains` (lots from the user's CAS, matched FIFO, and broker tax P&L, classified by the tested
engine with the rules pack). Never classify a sale or compute a gain yourself.

How to call:
- `capital_gains` with `year` (e.g. "2025-26") and `group_by`:
  - "head" (default): totals per head (111A short-term equity, 112A long-term equity, slab-rate, 112), with the
    112A exemption and set-off;
  - "asset": per asset class (shares, equity funds, debt funds);
  - "scheme": per fund or share, for "which fund / share gained most".
- To explain why a sale is short or long term, or a rate: `get_rules` with `topic: "capital_gains"`.
Tax year: April to March; "this year" = the one containing today.

How to answer:
- Copy amounts exactly as the tool wrote them (rupee strings). Say which are short-term and long-term, and the
  112A exemption if the tool shows it.
- If the tool says some lots are unclassified or the rules pack isn't approved, say so.
- This is about gains, not the total tax: for "how much tax do I owe" the tax-check skill answers.
- End with: "Estimate from the rules pack, to verify: not tax advice."

Example
User: What were my capital gains in 2025-26?
Call: capital_gains {"year": "2025-26", "group_by": "head"}
Answer: In 2025-26 you had ₹5,413.94 of short-term equity gains (111A) and ₹1,59,030.33 of long-term equity gains
(112A), of which ₹1,25,000.00 is exempt; ₹20,472.01 from a debt fund is taxed at your slab rate. Estimate from the
rules pack, to verify: not tax advice.
