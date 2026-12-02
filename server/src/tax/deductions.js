// Deductions found in Form 16 and the transactions, each with its evidence. The user confirms them.
import { deductionRule } from './engine/income.js';

/** "80C", or "80C (section 123 of the Income-tax Act)" when the pack's act is the 2025 Act. */
export function sectionLabel(pack, key) {
  const n = pack.sections?.[key]?.ita_2025;
  return n && /2025/.test(pack.act) ? `${key} (section ${n} of the Income-tax Act, 2025)` : key;
}

const regimesAllowing = (pack, key) => Object.entries(pack.regimes).filter(([, r]) => deductionRule(r, key)).map(([n]) => n);

/** The interest deduction for an age band (80TTA or 80TTB, by the pack's for_age_bands), or null. */
export function interestDeduction(pack, ageBand) {
  const deds = pack.regimes.old.deductions ?? {};
  return ['80TTA', '80TTB'].find((k) => deds[k] && (!deds[k].for_age_bands || deds[k].for_age_bands.includes(ageBand))) ?? null;
}

/** form16s: [{ id, import_id, fields }]; evidence: transactionEvidence(); → [{ section, label, status, amount_paise, … }] */
export function findDeductions(pack, { form16s, evidence, ageBand }) {
  const out = [];
  const add = (section, status, amountPaise, source, note = null) => {
    const old = pack.regimes.old.deductions?.[section];
    out.push({ section, label: sectionLabel(pack, section.replace(/_.*/, '')), status, amount_paise: amountPaise,
      allowed_in: regimesAllowing(pack, section), limit_old: old?.limit ?? null, source, note });
  };
  const claimed = new Set();
  for (const doc of form16s) {
    for (const [k, v] of Object.entries(doc.fields?.part_b?.chapter_via ?? {})) {
      if (!v) continue;
      claimed.add(k);
      add(k, 'claimed', v, { type: 'form16', doc_id: doc.id, import_id: doc.import_id }, 'in your Form 16');
    }
  }
  const fromTxns = (section, ev, note) => {
    if (ev.amount_paise && !claimed.has(section)) add(section, 'candidate', ev.amount_paise, { type: 'transactions', txn_ids: ev.txn_ids }, note);
  };
  fromTxns('80C', evidence.tax_saving, 'payments categorised "Tax-saving investments": confirm with receipts');
  fromTxns('80D', evidence.health_insurance, 'payments categorised "Insurance-Health": confirm who is covered');
  fromTxns('80CCD(1B)', evidence.nps, 'NPS contributions found in tax-saving payments');

  const tt = interestDeduction(pack, ageBand);
  if (tt && !claimed.has(tt)) {
    const ev = tt === '80TTA' ? evidence.savings_interest
      : { amount_paise: evidence.savings_interest.amount_paise + evidence.deposit_interest.amount_paise,
        txn_ids: [...evidence.savings_interest.txn_ids, ...evidence.deposit_interest.txn_ids] };
    if (ev.amount_paise) add(tt, 'derived', ev.amount_paise, { type: 'transactions', txn_ids: ev.txn_ids }, 'from the interest found; claimed automatically');
  }
  if (evidence.rent.amount_paise) add('HRA', 'hint', evidence.rent.amount_paise, { type: 'transactions', txn_ids: evidence.rent.txn_ids },
    'rent paid: HRA is exempt via your employer (old regime); check Form 16 exempt allowances');
  if (evidence.emi.amount_paise) add('24(b)_self_occupied', 'hint', evidence.emi.amount_paise, { type: 'transactions', txn_ids: evidence.emi.txn_ids },
    'EMIs include principal: enter the interest from the lender\'s certificate as a manual input');
  if (evidence.tax_paid.amount_paise) add('advance_tax', 'hint', evidence.tax_paid.amount_paise, { type: 'transactions', txn_ids: evidence.tax_paid.txn_ids },
    'tax payments found: enter advance / self-assessment tax as a manual input if these are for this year');
  return out;
}
