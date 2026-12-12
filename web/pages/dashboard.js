// Dashboard: one period's money in and out, where it went, and regular payments. Clicking a figure opens its transactions.
import { api, el, fill, folded, linkButton, muted, num, options, table, tableRow } from '../lib/util.js';
import { chartFigure, monthLabel } from '../lib/charts.js';

const TOP_CATEGORIES = 12;
const ui = {};
let period = null;

export function init(root) {
  ui.period = el('select', { 'aria-label': 'Period', onchange: () => { period = ui.period.value; show(); } });
  ui.body = el('div');
  root.append(el('div', { class: 'page-head' }, el('h1', {}, 'Dashboard'), ui.period), ui.body);
}

/** Loads at every visit, so it follows new imports. */
export async function show() {
  try {
    draw(await api('GET', `/api/dashboard${period ? `?period=${encodeURIComponent(period)}` : ''}`));
  } catch (e) {
    fill(ui.body, el('p', { class: 'bad' }, `The dashboard could not be loaded: ${e.message}`));
    period = null;   // the period may no longer exist: the next visit starts from the default
  }
}

function draw(d) {
  ui.period.hidden = d.empty;
  if (d.empty) {
    fill(ui.body, el('p', {}, 'No transactions yet. ', el('a', { href: '#imports' }, 'Import a statement'), ' to see your money here.'));
    return;
  }
  fill(ui.period, ...options(d.periods.map((p) => [p.id, p.label]), d.period.id));
  const { in: income, out, invested, kept } = d.totals;
  const card = (label, value, note) => el('div', { class: 'card' }, el('span', { class: 'label' }, label), el('span', { class: 'value' }, value),
    note ? el('span', { class: 'note' }, note) : null);
  const section = (title, ...body) => el('section', {}, el('h2', {}, title), ...body);
  fill(ui.body,
    muted(`${d.period.from} to ${d.period.to}. Transfers between your own accounts and card-bill payments are left out.`),
    el('div', { class: 'cards' },
      card('Money in', income.text),
      card('Money out', out.text, invested.paise ? `including ${invested.text} invested` : null),
      card(kept.paise >= 0 ? 'Left over' : 'Spent beyond income', kept.text.replace('-', ''))),
    section('Month by month', ...months(d)),
    section('Spending by category', ...categories(d)),
    section('Top merchants', merchants(d)),
    section('Subscriptions and regular payments', ...subscriptions(d.subscriptions)));
}

// ── links to the transactions behind a figure ──
const go = (filters) => { location.hash = `transactions?${new URLSearchParams(filters)}`; };
const openSpending = ({ from, to }, filter) => go({ from, to, direction: 'out', transfers: 'hide', ...filter });

function openMonth({ from, to }, month) {
  const [y, m] = month.split('-').map(Number);
  const last = `${month}-${new Date(y, m, 0).getDate()}`;
  go({ transfers: 'hide', from: month === from.slice(0, 7) ? from : `${month}-01`, to: month === to.slice(0, 7) ? to : last });
}

// ── sections ──
/** A chart with its table folded underneath, or just the table when there is too little to draw. */
const withChart = (spec, grid, onPick) => (spec.labels.length < 2 ? [grid] : [chartFigure(spec, { heading: false, onPick }), folded('Show as a table', grid)]);

function months({ months: rows, period: p }) {
  const grid = table(['Month', num('Money in'), num('Money out')],
    rows.map((m) => tableRow(linkButton(monthLabel(m.month), () => openMonth(p, m.month)), num(m.in), num(m.out))));
  return withChart({ kind: 'columns', title: 'Money in and money out per month', labels: rows.map((m) => m.month),
    series: [{ name: 'Money in', values: rows.map((m) => m.in_paise / 100) }, { name: 'Money out', values: rows.map((m) => m.out_paise / 100) }] },
  grid, (i) => openMonth(p, rows[i].month));
}

function categories({ categories: rows, period: p }) {
  const open = (c) => openSpending(p, { category_id: c.category === 'Uncategorised' ? 'none' : c.category_id });
  const grid = table(['Category', num('Amount'), num('Share'), num('Payments')],
    rows.map((c) => tableRow(linkButton(c.category, () => open(c)), num(c.amount), num(`${c.share_pct}%`), num(String(c.count)))), 'No spending in this period.');
  const top = rows.slice(0, TOP_CATEGORIES);
  return withChart({ kind: 'bars', title: 'Spending by category', labels: top.map((c) => `${c.category} · ${c.share_pct}%`),
    series: [{ name: 'Money out', values: top.map((c) => c.amount_paise / 100) }],
    note: rows.length > top.length ? `The ${top.length} largest of ${rows.length}.` : null }, grid, (i) => open(top[i]));
}

function merchants({ merchants: rows, period: p }) {
  const name = (m) => (m.merchant.startsWith('(') ? 'No name in the statement' : linkButton(m.merchant, () => openSpending(p, { q: m.merchant })));
  return table(['Merchant or person', num('Amount'), num('Payments')],
    rows.map((m) => tableRow(name(m), num(m.amount), num(String(m.count)))), 'No spending in this period.');
}

function subscriptions(s) {
  const rise = (r) => (r.price_rise ? `up from ${r.price_rise.from} to ${r.price_rise.to} (${monthLabel(r.price_rise.month)})` : '');
  return [
    s.rows.length ? muted(`Subscriptions cost about ${s.monthly} a month; other regular payments (rent, EMI, SIP) ${s.recurring_monthly}. From all your data, as of ${s.as_of}.`) : null,
    table(['Payment', 'How often', num('Usual amount'), num('Per month'), 'Next expected', 'Price change'],
      s.rows.map((r) => tableRow(r.merchant, r.interval, num(r.typical), num(r.monthly), r.next_expected, rise(r))),
      'None found yet: this needs at least a few months of data.')];
}
