---
name: transactions-lookup
description: finding or listing individual transactions ("show my Netflix charges", "list payments over ₹10,000 last month", "when did I last pay rent?", "find the duplicate charge at Social")
tools: search_transactions, list_categories, list_accounts, get_schema
thinking: false
---
# Transactions lookup

Use `search_transactions` and show the matching rows.

How to call it:
- `text` matches the narration and counterparty (a merchant or payee name, a word like "ATM").
- Combine filters: `category`, `account`, `from`/`to` dates (`YYYY-MM-DD`), `min_paise`/`max_paise` (₹1 = 100
  paise, so ₹10,000 = 1000000), `direction` (`out` for money spent, `in` for money received).
- "latest" / "last" → `order: "date"`; "biggest" → `order: "amount"`. `limit` at most 50.
- Periods: "last month" = the whole previous calendar month; "this year" = the financial year 1 April–31 March.

How to answer:
- A short list, newest first: date, a shortened narration or the counterparty, amount exactly as the tool wrote it.
  At most 10 rows; then say how many there are in total (`count`).
- If there is a `total`, give it as written. If nothing matches, say so.

Example
User: Show my Netflix charges this year (today 2026-03-31)
Call: search_transactions {"text": "NETFLIX", "from": "2025-04-01", "to": "2026-03-31", "order": "date"}
Answer: 12 Netflix charges from Apr 2025 to Mar 2026, ₹8,688.00 in total. Latest: 12 Mar 2026 ₹799.00; 12 Feb 2026 ₹799.00; … The price went from ₹649.00 to ₹799.00 in Oct 2025.
