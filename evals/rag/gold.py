"""The document questions: 48 the corpus answers and 12 it doesn't, several of them near misses."""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Gold:
    id: str
    question: str
    doc: str
    sections: tuple[str, ...]
    facts: tuple[str, ...]
    filters: dict = field(default_factory=dict)


@dataclass(frozen=True)
class Unanswerable:
    id: str
    question: str
    filters: dict = field(default_factory=dict)


def g(id: str, question: str, doc: str, sections: str | tuple[str, ...], facts: tuple[str, ...] | str,
      **filters) -> Gold:
    return Gold(id, question, doc, (sections,) if isinstance(sections, str) else sections,
                (facts,) if isinstance(facts, str) else facts, filters)


ANSWERABLE: list[Gold] = [
    # health policy (PDF)
    g("p01", "How long is the waiting period for pre-existing diseases?", "policy", "3.2 Pre-existing", "36 months"),
    g("p02", "Is cataract surgery covered, and up to how much?", "policy", ("2.5 Cataract", "3.3 Specific"), "40,000"),
    g("p03", "Will the insurer pay for my dental treatment?", "policy", "4 Exclusions", "accident"),
    g("p04", "What does exclusion code EX-05 mean?", "policy", "4 Exclusions", "obesity"),
    g("p05", "How long before a planned surgery must I ask for cashless approval?", "policy", "6.1 Cashless",
      "72 hours"),
    g("p06", "What is the daily limit on room rent?", "policy", "2.2 Room rent", "1%"),
    g("p07", "My father is 65. Will he have to pay part of a hospital claim himself?", "policy", "5 Co-payment",
      "10%"),
    g("p08", "Within how many days of discharge must I send the reimbursement claim papers?", "policy",
      "6.2 Reimbursement", "30 days"),
    g("p09", "How much does the policy pay for an ambulance?", "policy", "2.4 Ambulance", "2,000"),
    g("p10", "What is my health policy number and the sum insured?", "policy", "8 Policy schedule",
      ("NHS-2026-004417", "5,00,000")),
    g("p11", "If I forget to renew the health policy on time, how many days do I have?", "policy", "7.1 Grace",
      "30 days"),
    g("p12", "What no-claim bonus does the health policy give?", "policy", "7.3 Cumulative bonus", ("10%", "50%")),
    g("p13", "Are medical bills from before the hospital admission covered?", "policy", "2.3 Pre- and post",
      "30 days"),
    g("p14", "How many beds must a hospital have to count under the policy?", "policy", "1.1 Hospital", "10"),
    # home-loan agreement (PDF)
    g("l01", "What interest rate am I paying on the home loan?", "loan", "3.1 Rate of interest", "8.65%"),
    g("l02", "How often is the home loan interest rate reset?", "loan", "3.2 Interest reset", "three months"),
    g("l03", "Is there a penalty if I prepay part of my home loan?", "loan", "4.1 Part-prepayment",
      "no prepayment charge"),
    g("l04", "What is the smallest part-prepayment the lender accepts?", "loan", "4.1 Part-prepayment", "50,000"),
    g("l05", "What is my home loan EMI and on which day is it debited?", "loan", "2 Tenure and EMI",
      ("39,500", "5th")),
    g("l06", "What is the charge for paying an EMI late?", "loan", "5 Charges", "2% per month"),
    g("l07", "How much was the processing fee on the housing loan?", "loan", "5 Charges", "0.50%"),
    g("l08", "By when does the lender send the interest certificate I need for tax?", "loan",
      "7 Interest certificate", "30 April"),
    g("l09", "What can the lender do if I miss three EMIs in a row?", "loan", "8 Events of default", "SARFAESI"),
    g("l10", "How much did I borrow to buy the flat?", "loan", "1 Loan amount", "45,00,000"),
    # rent agreement (HTML)
    g("r01", "How much is my monthly rent and by which date is it due?", "rent", "2. Licence fee", ("28,000", "7th")),
    g("r02", "When will I get my money back after moving out of the rented flat?", "rent", "3. Security deposit",
      "30 days"),
    g("r03", "How much notice must I give before leaving the flat?", "rent", "5. Lock-in", "2 months"),
    g("r04", "By how much does the rent increase on renewal?", "rent", "4. Escalation", "5%"),
    g("r05", "Who pays the society maintenance charge, and how much is it?", "rent", "6. Maintenance", "2,500"),
    g("r06", "What is my landlord's PAN?", "rent", "8. Licensor", "ABCPD1234K"),
    g("r07", "How many ceiling fans were handed over with the flat?", "rent", "8. Licensor", "4"),
    g("r08", "How long is the lock-in period of the rent agreement?", "rent", "5. Lock-in", "6 months"),
    # tax FAQs (Markdown)
    g("f01", "What is the overall 80C deduction limit?", "faq25", "Q5.", "1,50,000"),
    g("f02", "What is the standard deduction for salaried people?", "faq25", "Q4.", "75,000", tax_year="2025-26"),
    g("f03", "Up to what income does the 87A rebate make tax nil?", "faq25", "Q3.", "12,00,000", tax_year="2025-26"),
    g("f04", "How much was the 87A rebate and its income limit?", "faq24", "Q1.", ("7,00,000", "25,000"),
      tax_year="2024-25"),
    g("f05", "Can I claim HRA exemption if I choose the new regime?", "faq25", "Q10.", "old regime"),
    g("f06", "What is the tax rate on long-term gains from selling shares?", "faq25", "Q12.", ("12.5%", "1,25,000")),
    g("f07", "What is the last date to file a belated return?", "faq25", "Q15.", "31 December"),
    g("f08", "How much can I deduct for my senior-citizen parents' health insurance premium?", "faq25", "Q6.",
      "50,000"),
    g("f09", "When are the advance tax instalments due?", "faq25", "Q16.", "15 June"),
    g("f10", "Is there a deduction for NPS beyond the 80C limit?", "faq25", "Q7.", "50,000"),
    # illustrative Act (TXT)
    g("a01", "What does section 129 provide?", "act", "Section 129", "higher education"),
    g("a02", "Under section 127, what is the most rent I can deduct per month?", "act", "Section 127", "5,000"),
    g("a03", "What deduction can a person with a severe disability claim?", "act", "Section 130", "1,25,000"),
    g("a04", "Is a cash donation of Rs 3,000 deductible?", "act", "Section 128", "2,000"),
    g("a05", "What interest is charged when advance tax paid falls short?", "act", "Section 201", "1%"),
    g("a06", "Which form supports the rent deduction for someone without HRA?", "act", "Section 127", "10BA"),
]

UNANSWERABLE: list[Unanswerable] = [
    Unanswerable("u01", "What no-claim bonus does my car insurance give?"),
    Unanswerable("u02", "Does my health policy cover maternity and childbirth expenses?"),
    Unanswerable("u03", "What interest rate does my fixed deposit earn?"),
    Unanswerable("u04", "How many days of notice does my employer need when I resign from my job?"),
    Unanswerable("u05", "What is the GST rate on restaurant bills?"),
    Unanswerable("u06", "Who is the nominee on my life insurance policy?"),
    Unanswerable("u07", "How are gains from cryptocurrency taxed?"),
    Unanswerable("u08", "Am I allowed to keep a pet dog in the rented flat?"),
    Unanswerable("u09", "What is the penalty for cancelling my gym membership early?"),
    Unanswerable("u10", "How much stamp duty is charged when buying a car?"),
    Unanswerable("u11", "What is the maximum loan-to-value ratio for a gold loan?"),
    Unanswerable("u12", "What is the annual fee on my credit card?"),
]
