"""Two made-up layouts with the right answers, shown to the model as examples."""

from __future__ import annotations

EXAMPLES: list[dict] = [
    {   # two date columns (pick the transaction date), a serial-number column, debit/credit, Indian commas
        "header_index": 3,
        "rows": [
            ["Detailed Statement"],
            ["Account Number", "XXXXXXXX0123", "Customer", "PRIYA NAIR"],
            [],
            ["S No.", "Value Date", "Transaction Date", "Cheque Number", "Transaction Remarks",
             "Withdrawal Amount (INR )", "Deposit Amount (INR )", "Balance (INR )"],
            ["1", "02/05/2025", "02/05/2025", None, "BIL/ONL/000123456789/TATA POWER/MUMBAI", "1,240.00", None,
             "48,760.00"],
            ["2", "03/05/2025", "03/05/2025", None, "MMT/IMPS/512300456789/PRIYA NAIR/KKBK", None, "15,000.00",
             "63,760.00"],
            ["3", "06/05/2025", "05/05/2025", "000045", "CHQ PAID-CTS-S.K. TRADERS", "21,000.00", None,
             "42,760.00"],
        ],
        "answer": {"date_column": "Transaction Date", "narration_column": "Transaction Remarks",
                   "amount_style": "debit_credit_columns", "debit_column": "Withdrawal Amount (INR )",
                   "credit_column": "Deposit Amount (INR )", "amount_column": None,
                   "balance_column": "Balance (INR )"},
    },
    {   # one signed amount column, a running total, ISO dates
        "header_index": 0,
        "rows": [
            ["Posting Date", "Details", "Reference", "Amount", "Running Total"],
            ["2025-06-01", "POS 4321 FRESH BASKET PUNE", "PS0601-77", "-845.50", "20154.50"],
            ["2025-06-02", "SALARY JUNE GLOBEX LTD", "SAL0602", "68000.00", "88154.50"],
            ["2025-06-04", "ATM CASH 0815 PUNE", "AT0604-12", "-5000.00", "83154.50"],
        ],
        "answer": {"date_column": "Posting Date", "narration_column": "Details", "amount_style": "signed_amount",
                   "debit_column": None, "credit_column": None, "amount_column": "Amount",
                   "balance_column": "Running Total"},
    },
]
