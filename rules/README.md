# Rules packs: tax facts as data

One file per tax year (`2024-25.json`, `2025-26.json`, `2026-27.json`). The tax calculator and the capital-gains
engine (Node, `server/src/tax/`) read **only** from these files: no rate, slab, limit or date is written in code.
The schema is enforced by `server/src/tax/pack-schema.js`.

## How a value gets in
1. Read it in **official text**: the e-filing portal's help pages, the Income Tax Department's reference tables and
   section pages, Budget speeches, PIB releases of the Finance Ministry and CBDT, the Finance Acts. Blogs and
   calculators are leads, never sources.
2. Put it in the pack block it belongs to, with `"source": "<key>"`; the key's entry in `sources` has the URL and the
   date it was checked (`verified_on`).
3. Anything not confirmed in official text goes in the pack's top-level `unverified` list, with what was assumed. The
   Tax page shows that list next to every answer that uses the pack.
4. Add a golden test when an official worked example exists (the Budget 2025 speech's table of tax at 8–50 lakh is
   in both the 2024-25 "present" and 2025-26 "proposed" packs). Derived tests (marginal relief, surcharge relief,
   capital-gains interplay) say so in their name and cite the rule they exercise.

## How a change goes live (approve flow)
A pack whose file hash differs from the last approved one is **pending**. Approving it (Tax page, or
`POST /api/tax/rules/:year/approve`) runs every golden test through the calculator and refuses on any failure.
Node's unit tests run every pack's tests too, so a wrong edit fails `npm test`.

## What the packs hold
- **2025-26** (AY 2026-27): new regime 0/5/10/15/20/25/30% at 4/8/12/16/20/24 lakh; rebate up to Rs 60,000 for
  total income up to Rs 12 lakh with marginal relief, not against 111A/112A gains; standard deduction Rs 75,000
  (new) / Rs 50,000 (old); surcharge 10/15/25% (old regime also 37% above 5 crore), capped at 15% on capital gains
  and dividends; cess 4%. Capital gains: 111A 20%, 112A 12.5% above Rs 1.25 lakh, others 12.5% without
  indexation; listed 12 months / others 24 months to be long term.
- **2024-25** (AY 2025-26): new regime 0/5/10/15/20/30% at 3/7/10/12/15 lakh; rebate up to Rs 7 lakh. Capital
  gains change on **23 July 2024** (transfers before: 111A 15%, 112A 10%, 36-month holding for gold/debt/other,
  20% with indexation; on or after: the 2025-26 rates). The Rs 1.25 lakh 112A exemption covers the whole year.
- **2026-27** (tax year, Income-tax Act, 2025 from 1 Apr 2026): rates unchanged (Finance Bill 2026 memo).
  Section numbers: 115BAC→202, 87A→156, standard deduction 16(ia)→19, 111A→196 (official section pages).
  Capital-gains and deduction blocks keep their 1961 section names as stable identifiers, with
  `section_ita_2025` beside them.

Every tax answer built on a pack is an estimate to verify, not tax advice.
