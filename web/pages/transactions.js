// Transactions: search, filter, sort, and fix a category. The filters live in the address, so other pages can link here.
import { api, button, el, field, fill, linkButton, message, num, plural, say, select, table, tableRow } from '../lib/util.js';

const PAGE = 50;
const ui = {};
let offset = 0, categories = [];

export function init(root) {
  const text = (name, attrs) => el('input', { name, ...attrs });
  ui.form = el('form', { class: 'filters', autocomplete: 'off' },
    field('Search', text('q', { type: 'search', maxlength: '100', placeholder: 'merchant or details' })),
    field('Account', select({ name: 'account_id' }, [['', 'All accounts']])),
    field('Category', select({ name: 'category_id' }, [['', 'All categories'], ['none', 'Uncategorised']])),
    field('Direction', select({ name: 'direction' }, [['', 'In and out'], ['out', 'Money out'], ['in', 'Money in']])),
    field('From', text('from', { type: 'date' })),
    field('To', text('to', { type: 'date' })),
    field('At least ₹', text('min', { inputmode: 'decimal' })),
    field('At most ₹', text('max', { inputmode: 'decimal' })),
    field('Own transfers', select({ name: 'transfers' }, [['', 'Show'], ['hide', 'Hide'], ['only', 'Only these']])),
    field('Sort', select({ name: 'sort' }, [['', 'Newest first'], ['oldest', 'Oldest first'], ['largest', 'Largest first']])),
    el('button', { type: 'reset' }, 'Clear filters'));
  ui.summary = el('p', { class: 'muted', role: 'status' });
  ui.rows = el('tbody');
  ui.msg = message();
  ui.prev = button('Previous', () => turn(-PAGE));
  ui.next = button('Next', () => turn(PAGE));
  root.append(el('div', { class: 'page-head' }, el('h1', {}, 'Transactions')), ui.form, ui.summary,
    table(['Date', 'Account', 'Details', 'Category', num('Amount')], ui.rows), ui.msg, el('div', { class: 'actions' }, ui.prev, ui.next));

  let wait = null;
  ui.form.addEventListener('submit', (e) => { e.preventDefault(); apply(); });
  ui.form.addEventListener('input', (e) => { clearTimeout(wait); wait = setTimeout(apply, e.target.matches('select, [type=date]') ? 0 : 350); });
  ui.form.addEventListener('reset', () => setTimeout(apply, 0));
}

const filters = () => [...new FormData(ui.form)].map(([k, v]) => [k, v.trim()]).filter(([, v]) => v);

/** Put the form's filters into the address; the shell then calls show() with them. */
function apply() {
  const query = new URLSearchParams(filters()).toString();
  const hash = `#transactions${query ? `?${query}` : ''}`;
  if (location.hash !== hash) location.hash = hash;
}

export async function show(params) {
  offset = 0;
  try {
    await loadChoices();
    for (const f of ui.form.elements) if (f.name && f !== document.activeElement) f.value = params.get(f.name) ?? '';
    await load();
  } catch (e) { say(ui.msg, e.message, false); }
}

async function loadChoices() {
  const [accounts, all] = await Promise.all([api('GET', '/api/accounts'), api('GET', '/api/categories')]);
  categories = all.filter((c) => c.system_key !== 'uncategorised');
  const replace = (name, options) => {
    const list = ui.form.elements[name], chosen = list.value;
    fill(list, ...[...list.children].filter((o) => ['', 'none'].includes(o.value)), ...options);
    list.value = chosen;
  };
  replace('account_id', accounts.map((a) => el('option', { value: a.id }, a.nickname)));
  replace('category_id', categoryOptions({ wholeGroups: true }));
}

/** Every category under its group. wholeGroups: a group itself can be picked too. */
function categoryOptions({ wholeGroups }) {
  const option = (c, text = c.name) => el('option', { value: c.id }, text);
  return categories.filter((c) => !c.parent_id).map((group) => {
    const inside = categories.filter((c) => c.parent_id === group.id);
    if (!inside.length) return option(group);
    return el('optgroup', { label: group.name }, wholeGroups ? option(group, `All of ${group.name}`) : null, ...inside.map((c) => option(c)));
  });
}

async function load() {
  const r = await api('GET', `/api/transactions?${new URLSearchParams([...filters(), ['limit', PAGE], ['offset', offset]])}`);
  say(ui.msg, '');
  ui.summary.textContent = r.total
    ? `${plural(r.total, 'transaction')}: ${r.out} out, ${r.in} in. Showing ${offset + 1} to ${offset + r.rows.length}.`
    : 'No transactions match these filters.';
  fill(ui.rows, ...r.rows.map(row));
  ui.prev.disabled = offset === 0;
  ui.next.disabled = offset + r.rows.length >= r.total;
}

async function turn(by) {
  offset = Math.max(0, offset + by);
  await load().catch((e) => say(ui.msg, e.message, false));
  ui.summary.scrollIntoView({ block: 'nearest' });
}

function row(t) {
  const incoming = t.amount_paise > 0;
  return tableRow(el('td', { class: 'nowrap' }, t.date), t.account,
    el('td', {}, t.counterparty ? el('div', {}, t.counterparty) : null, el('div', { class: 'narration' }, t.narration)),
    categoryCell(t),
    el('td', { class: incoming ? 'num ok' : 'num' }, incoming ? `+${t.amount}` : t.amount));
}

function categoryCell(t) {
  const tag = (text) => el('span', { class: 'tag' }, text);
  const cell = el('td', {}, linkButton(t.category, () => edit(t, cell), { title: 'Change the category' }), ' ',
    t.needs_review ? tag('to review') : null, t.is_transfer ? tag('own transfer') : null);
  return cell;
}

/** Pick another category in place. It is saved as a fix, so the categoriser learns from it. */
function edit(t, cell) {
  const choice = el('select', { 'aria-label': `Category of ${t.counterparty ?? t.narration}` }, el('option', { value: '' }, 'Keep as it is'), ...categoryOptions({ wholeGroups: false }));
  const editor = el('td', {}, choice);
  const back = () => { choice.removeEventListener('blur', back); editor.replaceWith(categoryCell(t)); };
  choice.addEventListener('keydown', (e) => { if (e.key === 'Escape') back(); });
  choice.addEventListener('blur', back);
  choice.addEventListener('change', async () => {
    if (!choice.value) return back();
    choice.removeEventListener('blur', back);
    try {
      await api('POST', '/api/review/fix', { ids: [t.id], category_id: Number(choice.value) });
      await load();
      return say(ui.msg, 'Category saved.', true);
    } catch (e) { back(); return say(ui.msg, e.message, false); }
  });
  cell.replaceWith(editor);
  choice.value = t.category_id ?? '';
  choice.focus();
}
