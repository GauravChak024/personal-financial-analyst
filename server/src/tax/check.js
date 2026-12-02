// Puts the tax check's input together and records where each figure came from. The user's own entries win.
import { interestDeduction } from './deductions.js';
import { toRupees } from './engine/money.js';

const sumOf = (docs, pick) => docs.reduce((a, d) => a + (pick(d.fields) ?? 0), 0);

/** {salary: {gross: 1}, tds: 2} → [['salary.gross', 1], ['tds', 2]] (two levels: group.field). */
function flatten(input) {
  return Object.entries(input).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.entries(v).map(([s, x]) => [`${k}.${s}`, x]) : [[k, v]]));
}
function setPath(obj, path, value) {
  const [k, s] = path.split('.');
  if (s === undefined) obj[k] = value;
  else (obj[k] ??= {})[s] = value;
}

/** → { input (rupees), inputs: [{ field, amount, source }], notes } */
export function assembleCheck(pack, { form16s, gains, evidence, profile }) {
  const input = {}, inputs = [], notes = [];
  const put = (field, rupees, source) => {
    if (!rupees) return;
    setPath(input, field, rupees);
    inputs.push({ field, amount: rupees, source });
  };

  if (form16s.length) {
    const doc = { type: 'form16', doc_ids: form16s.map((d) => d.id), import_ids: form16s.map((d) => d.import_id) };
    put('salary.gross', toRupees(sumOf(form16s, (f) => f.part_b?.gross_salary_paise)), doc);
    put('salary.exempt_allowances', toRupees(sumOf(form16s, (f) => Object.values(f.part_b?.exempt_allowances ?? {})
      .reduce((a, v) => a + (typeof v === 'number' ? v : 0), 0))), doc);
    put('salary.professional_tax', toRupees(sumOf(form16s, (f) => f.part_b?.professional_tax_paise)), doc);
    const keys = new Set(form16s.flatMap((d) => Object.keys(d.fields?.part_b?.chapter_via ?? {})));
    for (const k of keys) put(`deductions.${k}`, toRupees(sumOf(form16s, (f) => f.part_b?.chapter_via?.[k])), doc);
    put('tds', toRupees(sumOf(form16s, (f) => f.part_a?.tds_total_paise)), doc);
  } else notes.push('no Form 16 for this year: salary and TDS come only from manual inputs');

  const lotSource = { type: 'capital_gains', lots: gains.lots.filter((l) => !l.error).length, pack_version: gains.pack_version ?? null };
  if (gains.calc_input.by_rate) {
    if (gains.calc_input.by_rate.length) put('capital_gains.by_rate', gains.calc_input.by_rate, lotSource);
  } else {
    for (const [head, v] of Object.entries(gains.calc_input)) put(`capital_gains.${head}`, v, lotSource);
  }
  if (gains.unclassified.length) notes.push(`${gains.unclassified.length} capital-gains lots could not be classified: ${gains.unclassified[0].error}`);

  for (const k of ['savings_interest', 'deposit_interest', 'dividends']) {
    put(`other_income.${k}`, toRupees(evidence[k].amount_paise), { type: 'transactions', txn_ids: evidence[k].txn_ids });
  }
  const tt = interestDeduction(pack, profile.age_band);
  if (tt && input.deductions?.[tt] === undefined) {
    const ids = tt === '80TTA' ? evidence.savings_interest.txn_ids : [...evidence.savings_interest.txn_ids, ...evidence.deposit_interest.txn_ids];
    const amount = tt === '80TTA' ? input.other_income?.savings_interest : (input.other_income?.savings_interest ?? 0) + (input.other_income?.deposit_interest ?? 0);
    put(`deductions.${tt}`, amount, { type: 'derived', from: 'interest', txn_ids: ids });
  }

  for (const [field, value] of flatten(profile.manual ?? {})) {
    const i = inputs.findIndex((x) => x.field === field);
    if (i >= 0) inputs.splice(i, 1);
    setPath(input, field, value);
    inputs.push({ field, amount: value, source: { type: 'manual' } });
  }
  return { input: { ...input, age_band: profile.age_band, regime: 'both' }, inputs, notes };
}
