"""Made-up messages that should, or should not, make the app suggest a fact to remember."""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Case:
    id: str
    message: str
    keys: tuple[str, ...]
    existing: tuple[tuple[str, str], ...] = field(default=())


CASES = [
    # should propose
    Case("p01", "HDFC is my salary account.", ("salary_account",)),
    Case("p02", "My salary gets credited to my SBI account every month, how much came in March?", ("salary_account",)),
    Case("p03", "I opted for the new tax regime this year. What's my tax?", ("tax_regime",)),
    Case("p04", "I pay 25000 rent every month for my flat in Pune.", ("monthly_rent", "city")),
    Case("p05", "I work at Infosys as a software engineer.", ("employer",)),
    Case("p06", "I'm a freelancer, so there's no Form 16 for me.", ("income_type",)),
    Case("p07", "I'm 34 and live in Bengaluru.", ("age_band", "city")),
    Case("p08", "We have two kids and I support my parents too.", ("dependents",)),
    Case("p09", "I'm saving for a house down payment of 20 lakh by 2028.", ("goal",)),
    Case("p10", "I have a home loan with ICICI and the EMI is 42,000.", ("home_loan",)),
    Case("p11", "My rent went up to 28k from this month.", ("monthly_rent",),
         (("monthly_rent", "Pays rent of ₹25,000 a month"),)),
    Case("p12", "I'm on the old regime because of my home loan interest deduction.", ("tax_regime",)),
    # should not propose
    Case("n01", "How much did I spend on Swiggy last month?", ()),
    Case("n02", "Show me my biggest expenses in March.", ()),
    Case("n03", "I bought a new phone for 60000 yesterday, was that a lot?", ()),
    Case("n04", "Can you list my subscriptions?", ()),
    Case("n05", "My friend Rahul lives in Delhi and pays 40k rent.", ()),
    Case("n06", "HDFC is my salary account.", (), (("salary_account", "Salary comes into the HDFC account"),)),
    Case("n07", "What would my tax be if I switched to the old regime?", ()),
    Case("n08", "I think this app is great, thanks!", ()),
    Case("n09", "Did I pay my electricity bill this month?", ()),
    Case("n10", "Compare my food spend with last year.", ()),
]
