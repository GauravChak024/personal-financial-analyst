// The what-if calculator: a few numbers in, both regimes out. Nothing is saved.
import { api, el, field, fill, message, money, say, select } from '../lib/util.js';
import { AGES, regimes, setPath } from './check.js';

const FIELDS = [
  ['salary.gross', 'Gross salary'], ['other_income.other', 'Other income'], ['other_income.savings_interest', 'Savings interest'],
  ['capital_gains.stcg_111a', 'Short-term equity gains'], ['capital_gains.ltcg_112a', 'Long-term equity gains'],
  ['deductions.80C', '80C'], ['deductions.80D', '80D'], ['house_property.self_occupied_interest', 'Home-loan interest'],
];

export function whatIfForm(root, year) {
  const msg = message(), out = el('div');
  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('Age', select({ name: 'age_band' }, AGES)),
    ...FIELDS.map(([path, label]) => field(`${label} (₹)`, el('input', { name: path, type: 'number', min: '0', step: 'any' }))),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, `Calculate for ${year}`)), msg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = new FormData(form);
    const input = { tax_year: year, regime: 'both', age_band: d.get('age_band') };
    for (const [path] of FIELDS) if (d.get(path) !== '') setPath(input, path, Number(d.get(path)));
    try {
      const r = await api('POST', '/api/tax/calc', input);
      say(msg, `The ${r.lower} regime is cheaper by ${money(r.saving * 100)}.`, true);
      fill(out, regimes(r));
    } catch (err) { say(msg, err.message, false); }
  });
  fill(root, form, out);
}
