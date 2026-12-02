// "What if I had put ₹50,000 more into 80C?": the user's own tax check with a few inputs changed, before and after.
// Everything that isn't changed keeps its real value, so nobody (a model least of all) has to retype a salary.
import { formatInr } from '../lib/money.js';
import { calc, CalcInputError } from './engine/calc.js';
import { deductionRule } from './engine/income.js';

/** The inputs a question may change. Names are the calculator's own. */
export const WHAT_IF_FIELDS = ['salary.gross', 'salary.employer_nps', 'other_income.other', 'other_income.deposit_interest',
  'house_property.self_occupied_interest', 'deductions.80C', 'deductions.80D', 'deductions.80CCD(1B)'];

const inr = (rupees) => formatInr(Math.round(rupees * 100));
const REGIMES = ['new', 'old'];

function changeOne(input, { field, add, set }) {
  const [group, key] = [field.slice(0, field.indexOf('.')), field.slice(field.indexOf('.') + 1)];
  if ((add === undefined) === (set === undefined)) throw new CalcInputError(`${field}: give either add or set`);
  const before = input[group]?.[key] ?? 0;
  if (typeof before !== 'number') throw new CalcInputError(`${field} is entered in parts on the Tax page: change it there`);
  const after = set ?? before + add;
  if (after < 0) throw new CalcInputError(`${field}: it is ${inr(before)} now, so it can't go down by ${inr(-add)}`);
  input[group] = { ...input[group], [key]: after };
  return { field, name: key.replaceAll('_', ' '), before, after };
}

const inWords = (difference) => (difference === 0 ? 'no change' : `${inr(Math.abs(difference))} ${difference < 0 ? 'less' : 'more'}`);
const position = (payable) => (payable < 0 ? `${inr(-payable)} refund` : `${inr(payable)} to pay`);

/** What a reader would otherwise get wrong: a deduction a regime ignores, a limit, and payments found but not counted. */
function notesFor(pack, changed, found) {
  return changed.filter((c) => c.field.startsWith('deductions.')).flatMap(({ name, after }) => {
    const rule = (regime) => deductionRule(pack.regimes[regime], name);
    const limit = rule('old')?.limit ?? rule('old')?.self_limit;
    const waiting = found.find((d) => d.section === name && d.status === 'candidate');
    return [
      ...REGIMES.filter((r) => !rule(r)).map((r) => `The ${r} regime does not allow ${name}, so changing it makes no difference there.`),
      limit && after > limit ? `${name} counts only up to ${inr(limit)}.` : null,
      waiting ? `${formatInr(waiting.amount_paise)} of possible ${name} payments are in the transactions but not counted: they must be confirmed on the Tax page first.` : null,
    ].filter(Boolean);
  });
}

/** check: the user's own tax check; changes: [{ field, add | set }] in rupees; found: the deductions found for the year. */
export function whatIf(pack, check, changes, found) {
  const input = structuredClone(check.calc_input);
  const changed = changes.map((c) => changeOne(input, c));
  const then = calc(pack, input);
  return {
    tax_year: check.tax_year, regime: check.regime, regime_reason: check.regime_reason,
    changes: changed.map((c) => ({ input: c.name, now: inr(c.before), then: inr(c.after) })),
    rows: REGIMES.map((r) => ({ regime: r, tax_now: inr(check[r].total_tax), tax_then: inr(then[r].total_tax),
      change_in_tax: inWords(then[r].total_tax - check[r].total_tax),
      position_now: position(check[r].tax_payable_after_tds), position_then: position(then[r].tax_payable_after_tds) })),
    lower_then: then.lower, saving_with_lower_then: inr(then.saving),
    notes: [...notesFor(pack, changed, found), ...check.notes],
  };
}
