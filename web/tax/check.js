// The tax check: what you owe or get back, the details it uses, where each input came from, and deductions it found.
import { api, button, el, field, fill, folded, message, money, muted, num, plural, say, select, table, tableRow } from '../lib/util.js';

export const AGES = [['below_60', 'below 60'], ['60_to_80', '60 to 80'], ['80_plus', '80 or more']];
const DETAILS = [
  ['advance_tax', 'Advance or self-assessment tax paid'], ['tds', 'TDS (instead of Form 16\'s)'],
  ['salary.gross', 'Gross salary (instead of Form 16\'s)'], ['other_income.other', 'Other income'],
  ['house_property.self_occupied_interest', 'Home-loan interest (own home)'],
  ['deductions.80C', '80C'], ['deductions.80D', '80D'], ['deductions.80CCD(1B)', '80CCD(1B) NPS'],
];
const SOURCE = { form16: 'Form 16', capital_gains: 'capital gains', transactions: 'bank transactions', derived: 'worked out', manual: 'you' };
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const rupees = (amount) => money(amount * 100);   // the tax engine answers in rupees

/** path: "section.key" or "key". A null value removes it. */
export function setPath(object, path, value) {
  const [section, key] = path.split('.');
  if (key === undefined) { if (value === null) delete object[section]; else object[section] = value; return; }
  object[section] ??= {};
  if (value === null) delete object[section][key]; else object[section][key] = value;
  if (!Object.keys(object[section]).length) delete object[section];
}
const getPath = (object, path) => path.split('.').reduce((o, key) => o?.[key], object);

let latest = 0;   // a slow answer for a year you have left must not be drawn

export async function checkSection(root, year) {
  const mine = ++latest;
  const reload = () => checkSection(root, year);
  try {
    const profile = await api('GET', `/api/tax/profile/${year}`);
    const [check, deductions] = await Promise.all([api('GET', `/api/tax/check?year=${year}`), api('GET', `/api/tax/deductions?year=${year}`)]);
    if (mine === latest) fill(root, ...result(check), ...found(deductions.candidates, year, profile, reload), folded('Your details', detailsForm(year, profile, reload)), ...working(check));
  } catch (e) { if (mine === latest) fill(root, el('p', { class: 'bad' }, e.message)); }
}

function result(c) {
  const card = (label, amount, note = null, cls = '') => el('div', { class: 'card' }, el('span', { class: 'label' }, label),
    el('span', { class: `value ${cls}` }, rupees(amount)), note ? el('span', { class: 'note' }, note) : null);
  const employer = c.employer_computation?.tax_on_total_income;
  return [
    el('div', { class: 'cards' },
      c.payable > 0 ? card('Still to pay', c.payable, null, 'bad') : card(c.refund > 0 ? 'Refund due' : 'Nothing to pay', c.refund, null, 'ok'),
      card(`Tax, ${c.regime} regime`, c.total_tax, c.regime_reason),
      card('Already paid', c.paid, 'TDS and advance tax'),
      card(`Saved by the ${c.lower} regime`, c.saving_with_lower)),
    ...c.notes.map((n) => el('p', { class: 'bad' }, capital(n))),
    employer ? muted(`Your employer's Form 16 worked out tax of ${rupees(employer)} on salary.`) : null];
}

/** Deductions seen in your data. A candidate can be claimed with one click. */
function found(candidates, year, profile, reload) {
  if (!candidates.length) return [];
  const claim = async (c) => {
    const manual = structuredClone(profile.manual);
    setPath(manual, `deductions.${c.section}`, c.amount_paise / 100);
    await api('PUT', `/api/tax/profile/${year}`, { manual });
    reload();
  };
  return [el('h3', {}, 'Deductions found'), table(['Section', 'Status', num('Amount'), 'Allowed in', 'Note', ''], candidates.map((c) =>
    tableRow(c.label, c.status, num(money(c.amount_paise)), c.allowed_in.join(', ') || '—', el('td', { class: 'muted' }, c.note ?? ''),
      c.status === 'candidate' ? button('Claim', () => claim(c)) : '')))];
}

function detailsForm(year, profile, reload) {
  const msg = message();
  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('Age', select({ name: 'age_band' }, AGES, profile.age_band)),
    field('Regime', select({ name: 'regime' }, [['', 'the cheaper one'], ['new', 'new'], ['old', 'old']], profile.regime_preference ?? '')),
    ...DETAILS.map(([path, label]) => field(`${label} (₹)`, el('input', { name: path, type: 'number', min: '0', step: 'any', value: getPath(profile.manual, path) ?? '' }))),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Save and check again')), msg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = new FormData(form), manual = structuredClone(profile.manual);
    for (const [path] of DETAILS) setPath(manual, path, d.get(path) === '' ? null : Number(d.get(path)));
    try {
      await api('PUT', `/api/tax/profile/${year}`, { age_band: d.get('age_band'), regime_preference: d.get('regime') || null, manual });
      reload();
    } catch (err) { say(msg, err.message, false); }
  });
  return form;
}

function working(c) {
  const amount = (i) => (Array.isArray(i.amount) ? i.amount.map((g) => `${g.head} at ${g.rate_pct}%: ${rupees(g.amount)}`).join('; ') : rupees(i.amount));
  const source = ({ type, txn_ids: ids, lots }) => `${SOURCE[type] ?? type}${ids ? ` (${plural(ids.length, 'transaction')})` : ''}${lots === undefined ? '' : ` (${plural(lots, 'sale')})`}`;
  return [
    folded('Where each input came from', table(['Input', num('Amount'), 'Source'], c.inputs.map((i) => tableRow(i.field, num(amount(i)), source(i.source))))),
    folded('How it was worked out', regimes(c), muted(`Rules pack ${c.pack_version}.`))];
}

/** Both regimes side by side, step by step. */
export function regimes(result) {
  return el('div', { class: 'two' }, ...[result.new, result.old].map((r) => el('div', {}, el('h3', {}, `${capital(r.regime)} regime: ${rupees(r.total_tax)}`),
    table(['Step', num('Amount')], r.steps.map((s) => tableRow(el('td', { title: s.rule ?? '' }, s.label), num(s.inr)))))));
}
