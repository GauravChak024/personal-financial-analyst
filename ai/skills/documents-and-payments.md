---
name: documents-and-payments
description: comparing what a document of the user's says with what they really paid: rent against the rental agreement, EMI against the loan agreement, premium against the policy ("does the rent I pay match my agreement?", "am I paying the EMI my loan agreement says?", "have I paid the rent in my lease every month?")
tools: search_docs, spend_summary, search_transactions, list_categories
thinking: false
---
# Documents against payments

The question needs what the document says, when it applies, and what the bank statements show. Always make these three
calls, in this order, before answering:

1. The amount in the document: `search_docs` with `collections`: ["personal"] and a `query` about the amount only
   ("monthly rent amount", "EMI amount", "insurance premium amount"). One topic per search: a query that also asks for
   dates or names finds nothing.
2. The rest of that document: `search_docs` again with `query`: "start date and term" and `document_ids`: [the
   `document_id` of the result that gave the amount]. It returns the document's dates and names.
3. The payments. For something paid every month (rent, EMI): `spend_summary` with `group_by`: "month" and `categories`:
   ["Rent"] or ["EMI"]. For something paid once or twice a year (insurance premium): `search_transactions` with
   `category`: "Insurance-Health" (or the category of that insurance). Without dates both cover all the data.

How to answer, in 2–4 sentences:
- Say first whether the amounts match. Then the document's amount and the amount paid, each copied exactly, the months
  it was paid, and any month without a payment (a month showing ₹0.00).
- Compare the dates: always give the document's start date. If it starts after the payments (or ended before them), say
  that they belong to an earlier (or later) arrangement, so they can't show whether this agreement is being followed.
- Don't guess why two amounts differ (no "this suggests" or "possibly"), and never work out differences, totals or arrears yourself.
- Cite the document once, in brackets: ("<title>", <section_path>).
- If the first search finds nothing, say "Not found in your documents." and still give what was paid. If no payment is
  found, give what the document says and that no payment was found.

Example
User: Is the maintenance I pay what my society agreement says?
Call: search_docs {"query": "monthly maintenance amount", "collections": ["personal"]}
Call: search_docs {"query": "start date and term", "document_ids": [12]}
Call: spend_summary {"group_by": "month", "categories": ["Maintenance"]}
Answer: The amounts don't match: the agreement says Rs 4,100 a month from 1 July 2031, and you paid ₹3,600.00 in every
month from April 2030 to March 2031. Those payments were made before the agreement starts, so they don't show whether it
is being followed. ("Society Agreement", 3 Charges)
