// The tax check: both regimes, tax already paid, what's due or refunded, and what's missing.
import { calc } from './engine/calc.js';
import { assembleCheck } from './check.js';
import { findDeductions } from './deductions.js';
import { transactionEvidence } from './evidence.js';
import { createProfileRepo } from './profile.js';
import { whatIf } from './what-if.js';

const rupeesOrNull = (paise) => (paise == null ? null : paise / 100);

export function createTaxService({ db, rules, investments }) {
  const profiles = createProfileRepo(db);
  const form16s = (year) => investments.repo.taxDocs(year).filter((d) => d.type === 'form16');

  function deductions(year) {
    const { pack, version } = rules.get(year);
    const profile = profiles.get(year);
    return { tax_year: year, pack_version: version, age_band: profile.age_band,
      candidates: findDeductions(pack, { form16s: form16s(year), evidence: transactionEvidence(db, year), ageBand: profile.age_band }) };
  }

  function check(year) {
    const { pack, version } = rules.get(year);
    const profile = profiles.get(year);
    const docs = form16s(year);
    const evidence = transactionEvidence(db, year);
    const { input, inputs, notes } = assembleCheck(pack, { form16s: docs, gains: investments.capitalGains(year), evidence, profile });
    const pending = investments.repo.pendingTaxDocs(year);
    if (pending.length) notes.push(`${pending.length} Form 16 waiting for review (not used): Tax page → Documents`);

    const result = calc(pack, input);
    const form16Regime = docs.map((d) => d.fields?.regime).find((r) => r === 'new' || r === 'old');
    const regime = profile.regime_preference ?? form16Regime ?? result.lower;
    const chosen = result[regime];
    const paid = chosen.tds + chosen.advance_tax;
    return {
      tax_year: year, estimate: true, pack_version: version, age_band: profile.age_band,
      regime, regime_reason: profile.regime_preference ? 'your preference' : form16Regime ? 'the regime on your Form 16' : 'the lower of the two',
      lower: result.lower, saving_with_lower: result.saving,
      total_tax: chosen.total_tax, paid, payable: Math.max(0, chosen.tax_payable_after_tds), refund: Math.max(0, -chosen.tax_payable_after_tds),
      inputs, notes, calc_input: input, new: result.new, old: result.old,
      employer_computation: docs.length === 1 ? {   // what the employer worked out, to compare
        total_income: rupeesOrNull(docs[0].fields?.part_b?.total_income_paise),
        tax_on_total_income: rupeesOrNull(docs[0].fields?.part_b?.tax_on_total_income_paise) } : null,
    };
  }

  /** The same check with some inputs changed: changes = [{ field, add | set }], in rupees. */
  const checkWhatIf = (year, changes) => whatIf(rules.get(year).pack, check(year), changes, deductions(year).candidates);

  return { check, checkWhatIf, deductions, profile: profiles };
}
