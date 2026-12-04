"""The made-up personal documents: a health policy, a home loan and a rent agreement."""

from __future__ import annotations

from evals.rag.pdf_doc import Heading as H
from evals.rag.pdf_doc import Item
from evals.rag.pdf_doc import Para as P
from evals.rag.pdf_doc import Table as T

POLICY_TITLE = "Northwind Health Shield Policy"
POLICY: list[Item] = [
    H(POLICY_TITLE, 1),
    P("Policy wording issued by Northwind Assurance Ltd (a synthetic insurer created for testing). This document "
      "sets out the cover, the waiting periods, the exclusions and the claim procedure for the insured persons named "
      "in the schedule. Read it together with the schedule and any endorsements."),
    H("1 Definitions", 2),
    H("1.1 Hospital", 3),
    P("Hospital means an institution registered with the local authority for in-patient care that has at least 10 "
      "in-patient beds in towns with a population below ten lakh and at least 15 beds elsewhere, qualified nursing "
      "staff round the clock, a fully equipped operation theatre and daily patient records."),
    H("1.2 Pre-existing disease", 3),
    P("Pre-existing disease means any condition, ailment, injury or disease that was diagnosed by a physician, or "
      "for which medical advice or treatment was received, within 48 months before the policy was first issued by "
      "the insurer."),
    H("1.3 Day care treatment", 3),
    P("Day care treatment means a medical treatment or surgical procedure undertaken under general or local "
      "anaesthesia in a hospital or day care centre in less than 24 hours because of technological advancement, "
      "which would otherwise have required hospitalisation of more than 24 hours."),
    H("2 What is covered", 2),
    H("2.1 In-patient hospitalisation", 3),
    P("The insurer will pay the medical expenses for in-patient care when the insured person is hospitalised for "
      "at least 24 consecutive hours on the advice of a doctor, up to the sum insured. Covered expenses include room "
      "charges, nursing, surgeon and consultant fees, anaesthesia, blood, oxygen, operation theatre charges, "
      "medicines and diagnostics used during the stay."),
    H("2.2 Room rent limit", 3),
    P("Room rent, boarding and nursing charges are payable up to 1% of the sum insured per day for a normal room "
      "and up to 2% of the sum insured per day for an intensive care unit. If the insured person chooses a room "
      "above the limit, all associated medical expenses are reduced in the same proportion, except medicines and "
      "consumables."),
    H("2.3 Pre- and post-hospitalisation", 3),
    P("Medical expenses incurred in the 30 days before the date of admission and in the 60 days after discharge "
      "are covered, provided they relate to the same condition for which the hospitalisation claim was admitted."),
    H("2.4 Ambulance cover", 3),
    P("Road ambulance charges for transferring the insured person to the nearest hospital in an emergency are paid "
      "up to Rs 2,000 per hospitalisation."),
    H("2.5 Cataract and day care procedures", 3),
    P("Day care procedures listed in Annexure II are covered up to the sum insured. Cataract surgery is covered up "
      "to Rs 40,000 per eye in any one policy year, after the specific waiting period in clause 3.3."),
    H("3 Waiting periods", 2),
    H("3.1 Initial waiting period", 3),
    P("No claim is payable for any illness contracted within the first 30 days from the start of the first policy, "
      "except claims arising from an accident. This waiting period does not apply on renewal without a break."),
    H("3.2 Pre-existing diseases", 3),
    P("Expenses related to a pre-existing disease and its direct complications are covered only after 36 months of "
      "continuous coverage from the date of the first policy with the insurer. If the sum insured is increased, the "
      "waiting period applies afresh to the increased amount."),
    H("3.3 Specific diseases and procedures", 3),
    P("The following are covered only after 24 months of continuous coverage: cataract, benign prostatic "
      "hypertrophy, hernia of all types, hydrocele, joint replacement surgery other than after an accident, "
      "kidney stones, gall bladder stones and varicose veins."),
    H("4 Exclusions", 2),
    P("The insurer will not pay for any claim arising from the permanent exclusions listed in Table 4, whatever the "
      "length of cover. Code numbers are used on claim rejection letters."),
    T("Table 4: Permanent exclusions", [
        ["Code", "Exclusion", "Notes"],
        ["EX-01", "Cosmetic or plastic surgery", "Unless needed after an accident, burns or cancer"],
        ["EX-02", "Dental treatment", "Unless it requires hospitalisation after an accident"],
        ["EX-03", "Spectacles, contact lenses and hearing aids", "Not covered in any case"],
        ["EX-04", "Self-inflicted injury or attempted suicide", "Not covered"],
        ["EX-05", "Treatment for obesity or weight control", "Unless BMI is 40 or above with doctor's advice"],
        ["EX-06", "Experimental or unproven treatment", "As defined by the medical council"],
        ["EX-07", "Hazardous sports such as para-gliding and scuba diving", "Not covered"],
        ["EX-08", "Treatment outside India", "Not covered under this policy"],
    ]),
    H("5 Co-payment", 2),
    P("For an insured person aged 61 years or more at the time of admission, every admissible claim is subject to a "
      "co-payment of 10%: the insured person bears 10% of the admissible amount and the insurer pays the rest. No "
      "co-payment applies to insured persons aged 60 or below."),
    H("6 Claims procedure", 2),
    H("6.1 Cashless claims", 3),
    P("Cashless treatment is available only at network hospitals. For a planned admission the pre-authorisation "
      "request must reach the third-party administrator at least 72 hours before admission; for an emergency "
      "admission, within 24 hours of admission. The insurer decides on a pre-authorisation within 1 hour of "
      "receiving complete documents."),
    H("6.2 Reimbursement claims", 3),
    P("For treatment at a non-network hospital, the claim form with the original bills, discharge summary, "
      "investigation reports and payment receipts must be submitted within 30 days of discharge. Post-"
      "hospitalisation bills must be submitted within 15 days of the end of the 60-day post-hospitalisation period. "
      "The insurer settles a complete claim within 30 days of receiving the last document."),
    H("7 Renewal and cancellation", 2),
    H("7.1 Grace period", 3),
    P("The policy can be renewed within a grace period of 30 days after the expiry date without losing continuity "
      "benefits. No claim is payable for an illness contracted or treatment taken during the grace period."),
    H("7.2 Free look period", 3),
    P("A new policyholder may review the policy for 15 days from receipt of the policy document and cancel it if "
      "not satisfied. The premium is refunded after deducting stamp duty and the cost of any pre-policy medical "
      "tests."),
    H("7.3 Cumulative bonus", 3),
    P("For every claim-free policy year the sum insured increases by 10% of the base sum insured, up to a maximum of "
      "50%. If a claim is made, the bonus is reduced by 10% of the base sum insured at the next renewal."),
    H("8 Policy schedule", 2),
    T("Schedule of insurance", [
        ["Item", "Detail"],
        ["Policy number", "NHS-2026-004417"],
        ["Insured persons", "Ravi Kumar (self, 38), Meera Kumar (spouse, 35)"],
        ["Plan", "Family floater"],
        ["Sum insured", "Rs 5,00,000"],
        ["Annual premium", "Rs 14,860 including GST"],
        ["Policy period", "1 April 2026 to 31 March 2027"],
        ["Nominee", "Meera Kumar"],
    ]),
]

LOAN_TITLE = "Home Loan Agreement"
LOAN: list[Item] = [
    H(LOAN_TITLE, 1),
    P("This agreement is made between Lakeview Housing Finance Ltd (a synthetic lender created for testing), "
      "called the Lender, and Ravi Kumar, called the Borrower, for the purchase of residential flat number B-904, "
      "Palm Residency, Pune."),
    H("1 Loan amount and purpose", 2),
    P("The Lender agrees to lend Rs 45,00,000 to the Borrower for buying the property described above. The loan is "
      "disbursed directly to the seller in up to three tranches against the stages of construction certified by the "
      "Lender's engineer."),
    H("2 Tenure and EMI", 2),
    P("The loan is repayable over 240 months in equated monthly instalments of Rs 39,500, due on the 5th of every "
      "month by auto-debit from the Borrower's savings account. The first EMI is due on the 5th of the month after "
      "the final disbursement; before that the Borrower pays pre-EMI interest on the amount disbursed."),
    H("3 Interest", 2),
    H("3.1 Rate of interest", 3),
    P("The loan carries a floating rate of interest, currently 8.65% per annum, equal to the Lender's External "
      "Benchmark Lending Rate (linked to the RBI repo rate) plus a spread of 2.15%. The spread stays fixed for the "
      "tenure unless the Borrower's credit profile changes materially."),
    H("3.2 Interest reset", 3),
    P("The rate is reset every three months, on 1 January, 1 April, 1 July and 1 October, to reflect changes in the "
      "repo rate. On a reset the Lender keeps the EMI unchanged and adjusts the remaining tenure, unless the tenure "
      "would exceed the Borrower's age of 70, in which case the EMI is revised."),
    H("4 Prepayment and foreclosure", 2),
    H("4.1 Part-prepayment", 3),
    P("The Borrower may prepay part of the loan at any time after six months from the first disbursement. Each part-"
      "prepayment must be at least Rs 50,000. No prepayment charge applies to a floating rate loan taken by an "
      "individual for a purpose other than business."),
    H("4.2 Foreclosure", 3),
    P("The Borrower may close the loan fully by paying the outstanding principal, interest to date and any dues, "
      "with 15 days' written notice. The Lender returns the original title documents within 30 days of closure."),
    H("5 Charges", 2),
    T("Table 2: Schedule of charges", [
        ["Charge", "Amount"],
        ["Processing fee", "0.50% of the loan amount, minimum Rs 10,000"],
        ["Late payment of EMI", "Penal charge of 2% per month on the overdue amount"],
        ["Cheque or auto-debit bounce", "Rs 750 per instance"],
        ["Duplicate interest certificate", "Rs 250"],
        ["Conversion from floating to fixed rate", "0.5% of principal outstanding"],
    ]),
    H("6 Security and insurance", 2),
    P("The loan is secured by an equitable mortgage of the property in favour of the Lender. The Borrower shall keep "
      "the property insured against fire, earthquake and flood for its full reconstruction value, with the Lender "
      "named as loss payee, and shall produce the renewed policy every year."),
    H("7 Interest certificate", 2),
    P("By 30 April every year the Lender issues a provisional and a final interest certificate showing the principal "
      "and the interest paid in the previous financial year, which the Borrower may use to claim deductions for "
      "interest on a housing loan and for principal repayment, as the tax law allows."),
    H("8 Events of default", 2),
    P("It is an event of default if the Borrower fails to pay three consecutive EMIs, gives false information, sells "
      "or lets the property without the Lender's consent, or becomes insolvent. On default the Lender may recall the "
      "whole loan and enforce the mortgage under the SARFAESI Act after a 60-day notice."),
]

RENT_TITLE = "Leave and Licence Agreement"
RENT_HTML = """<!DOCTYPE html><html><head><title>Leave and Licence Agreement</title>
<style>body{font-family:serif}</style></head><body>
<nav>Home | Documents | Help</nav>
<h1>Leave and Licence Agreement</h1>
<p>This synthetic agreement is made at Pune between Sunita Deshpande (the Licensor) and Ravi Kumar (the Licensee) for
flat number 12, Rose Apartments, Kothrud, Pune. No real person or property is described.</p>
<h2>1. Term</h2>
<p>The licence is for 11 months starting 1 June 2026 and ending 30 April 2027. It may be renewed by mutual written
consent on terms agreed at that time.</p>
<h2>2. Licence fee</h2>
<p>The Licensee shall pay a monthly licence fee (rent) of Rs 28,000 on or before the 7th day of each English calendar
month by bank transfer to the Licensor's account. A delay beyond the 15th attracts interest at 1.5% per month.</p>
<h2>3. Security deposit</h2>
<p>The Licensee has paid an interest-free refundable security deposit of Rs 84,000, equal to three months' rent. The
Licensor shall refund it within 30 days of the Licensee vacating and handing over the keys, after deducting unpaid
dues and the cost of repairing damage beyond normal wear and tear.</p>
<h2>4. Escalation</h2>
<p>On renewal the licence fee increases by 5% over the last fee paid.</p>
<h2>5. Lock-in and notice</h2>
<p>Neither party may end the agreement during the first 6 months (lock-in period), except for breach. After the
lock-in, either party may terminate by giving 2 months' written notice.</p>
<h2>6. Maintenance and utilities</h2>
<ul><li>The society maintenance charge of Rs 2,500 per month is paid by the Licensee.</li>
<li>Electricity, piped gas and internet bills are paid by the Licensee as per actual use.</li>
<li>Property tax and major structural repairs are the Licensor's responsibility.</li></ul>
<h2>7. Use of premises</h2>
<p>The premises shall be used only for residence by the Licensee and family. Sub-letting, commercial use and any
structural change are not allowed. The Licensee shall follow the rules of the housing society.</p>
<h2>8. Licensor's PAN for HRA</h2>
<p>As the annual rent exceeds Rs 1,00,000, the Licensor has provided PAN ABCPD1234K so that the Licensee can claim
house rent allowance from the employer. The Licensor shall issue monthly rent receipts on request.</p>
<table><caption>Table 1: Inventory handed over</caption>
<tr><th>Item</th><th>Quantity</th><th>Condition</th></tr>
<tr><td>Ceiling fans</td><td>4</td><td>Working</td></tr>
<tr><td>Wardrobes</td><td>2</td><td>Good</td></tr>
<tr><td>Geyser</td><td>1</td><td>Working</td></tr>
<tr><td>Modular kitchen with chimney</td><td>1</td><td>Good</td></tr>
</table>
<h2>9. Registration</h2>
<p>The agreement is registered with the Sub-Registrar. Stamp duty and registration charges are shared equally by
both parties.</p>
<footer>Generated for testing. Not a legal document.</footer>
</body></html>
"""
