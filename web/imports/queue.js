// The review queue: rows the categoriser was unsure about, grouped by who was paid, biggest groups first.
import { button, el, money, muted, num, table, tableRow } from '../lib/util.js';
import { categorySelect } from './categories.js';

const MAX_GROUPS = 60;
const SOURCE = { rule: 'a rule', model: 'the model', llm: 'the LLM', user: 'you' };
const RULE_FIELD = { counterparty: 'counterparty', upi_handle: 'upi_handle', narration: 'narration_contains' };
const HEADS = ['Who or what', num('Rows'), num('Amount'), 'Suggested', 'Category', 'Always do this', ''];

/** fix(ids, categoryId, rule) saves a choice. */
export function queueTable({ groups }, categories, fix) {
  if (!groups.length) return [muted('Nothing to review.')];
  return [
    table(HEADS, groups.slice(0, MAX_GROUPS).flatMap((g) => groupRows(g, categories, fix))),
    groups.length > MAX_GROUPS ? muted(`${groups.length - MAX_GROUPS} smaller groups are not shown: fix these first.`) : null];
}

function suggestion(s) {
  if (!s) return '—';
  return el('td', {}, s.category_name, el('div', { class: 'muted small' }, `by ${SOURCE[s.source] ?? s.source}${s.confidence ? `, ${Math.round(s.confidence * 100)}% sure` : ''}`));
}

function groupRows(g, categories, fix) {
  const choice = categorySelect(categories, g.suggestion?.category_id);
  const makeRule = el('input', { type: 'checkbox', 'aria-label': `Make a rule for ${g.label}` });
  const pattern = el('input', { value: g.label, size: '16', 'aria-label': `Text the rule looks for, for ${g.label}`, hidden: true });
  makeRule.addEventListener('change', () => { pattern.hidden = !makeRule.checked; });
  const direction = g.credit_paise === 0 ? 'debit' : g.debit_paise === 0 ? 'credit' : null;
  const rule = () => (makeRule.checked ? { [RULE_FIELD[g.by] ?? 'narration_contains']: pattern.value, direction } : null);
  const samples = el('tr', { hidden: true }, el('td', { colspan: String(HEADS.length) }, samplesTable(g, categories, fix)));
  return [
    tableRow(g.label, num(String(g.count)), num([g.debit_paise ? `−${money(g.debit_paise)}` : '', g.credit_paise ? `+${money(g.credit_paise)}` : ''].filter(Boolean).join(' ')),
      suggestion(g.suggestion), choice, el('td', {}, el('label', { class: 'check' }, makeRule, 'Make a rule'), pattern),
      el('td', {}, el('div', { class: 'actions' },
        button(g.count > 1 ? `Apply to ${g.count}` : 'Apply', () => fix(g.ids, choice.value, rule()), { class: 'primary' }),
        button('Rows', () => { samples.hidden = !samples.hidden; }, { class: 'quiet' })))),
    samples];
}

function samplesTable(g, categories, fix) {
  const rows = g.samples.map((t) => {
    const choice = categorySelect(categories, t.category_id);
    return tableRow(el('td', { class: 'nowrap' }, t.date), t.account, el('td', { class: 'narration' }, t.narration), num(money(t.amount_paise)),
      el('td', { class: 'muted' }, t.reason ?? ''), el('td', {}, el('div', { class: 'actions' }, choice, button('Fix', () => fix([t.id], choice.value)))));
  });
  return el('div', {}, table(['Date', 'Account', 'Details', num('Amount'), 'Why', ''], rows),
    g.count > g.samples.length ? muted(`The first ${g.samples.length} of ${g.count}.`) : null);
}
