// The finance tools as plain functions (paise + display strings, evidence stored, model view capped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftTaxYear, taxYearOf, taxYearPeriod, todayIst } from '../src/lib/dates.js';
import { formatInr } from '../src/lib/money.js';
import { createFinanceTools } from '../src/chat/tools/index.js';
import { EXAMPLE_SQL } from '../src/chat/tools/catalog.js';
import { withDisplayColumns } from '../src/chat/tools/sql.js';
import { chatDb, EXPECT } from './chat-fixtures.js';

const NOW = Date.parse('2026-12-11T20:00:00Z');   // 01:30 on 12 Dec in IST

function setup(opts = {}) {
  const { db, ids } = chatDb();
  const tools = createFinanceTools({ db, now: () => NOW, ...opts });
  return { db, ids, tools };
}

test('money: Indian grouping, sign, paise; IST date; financial year', () => {
  assert.equal(formatInr(0), '₹0.00');
  assert.equal(formatInr(99), '₹0.99');
  assert.equal(formatInr(4521000), '₹45,210.00');
  assert.equal(formatInr(10000000), '₹1,00,000.00');
  assert.equal(formatInr(1234567890), '₹1,23,45,678.90');
  assert.equal(formatInr(-45000), '-₹450.00');
  assert.equal(formatInr(null), null);
  assert.equal(todayIst(NOW), '2026-12-12');
  assert.deepEqual([taxYearOf('2026-12-12'), taxYearOf('2027-03-31'), shiftTaxYear('2026-27', -1)], ['2026-27', '2026-27', '2025-26']);
  assert.deepEqual(taxYearPeriod('2026-27'), { from: '2026-04-01', to: '2027-03-31' });
});

test('spend_summary: by category, transfers left out unless asked, totals with display strings', async () => {
  const { tools } = setup();
  const r = await tools.call('spend_summary', {});
  assert.equal(r.error, undefined, r.error);
  assert.match(r.evidence_id, /^e_/);
  assert.deepEqual([r.from, r.to, r.direction, r.group_by], ['2026-01-05', '2026-03-31', 'out', 'category']);
  const food = r.rows.find((x) => x.key === 'Food delivery');
  assert.deepEqual(food, { key: 'Food delivery', amount_paise: EXPECT.foodDeliveryOut, amount: '₹1,380.50', count: 3 });
  assert.equal(r.total_paise, EXPECT.spendOutAll);
  assert.equal(r.total, formatInr(EXPECT.spendOutAll));
  assert.ok(!r.rows.some((x) => x.key === 'Credit card bill'));
  assert.equal(r.rows[0].key, 'Rent', 'largest first');
  const withTransfers = await tools.call('spend_summary', { include_transfers: true });
  assert.equal(withTransfers.total_paise, EXPECT.spendOutAll + 500000);
});

test('spend_summary: months zero-filled; filters by group, Uncategorised, account; money in', async () => {
  const { tools } = setup();
  const months = await tools.call('spend_summary', { group_by: 'month', categories: ['food delivery'] });
  assert.deepEqual(months.rows.map((r) => [r.key, r.amount_paise]), [['2026-01', 77050], ['2026-02', 0], ['2026-03', 61000]]);
  const group = await tools.call('spend_summary', { group_by: 'group', categories: ['Food & drink'] });
  assert.deepEqual(group.rows.map((r) => [r.key, r.amount_paise]), [['Food & drink', EXPECT.foodDeliveryOut]]);
  const unc = await tools.call('spend_summary', { categories: ['Uncategorised'] });
  assert.equal(unc.total_paise, 10000);
  const card = await tools.call('spend_summary', { accounts: ['9876'], group_by: 'account' });
  assert.deepEqual(card.rows.map((r) => [r.key, r.amount_paise]), [['Card', 249900 + 64900]]);
  const quarter = await tools.call('spend_summary', { from: '2026-03-01', to: '2026-03-31', group_by: 'merchant' });
  assert.equal(quarter.rows[0].key, 'LANDLORD');
  const income = await tools.call('spend_summary', { direction: 'in' });
  assert.deepEqual(income.rows.map((r) => [r.key, r.amount]), [['Salary', '₹1,00,000.00']]);
});

test('bad arguments and unknown names come back as errors the agent can fix, with evidence stored', async () => {
  const { tools } = setup();
  const bad = await tools.call('spend_summary', { group_by: 'weekly' });
  assert.match(bad.error, /group_by/);
  assert.ok(tools.evidence.get(bad.evidence_id), 'errors are evidence too');
  assert.match((await tools.call('spend_summary', { categories: ['Fod'] })).error, /unknown category "Fod".*list_categories/);
  assert.match((await tools.call('spend_summary', { accounts: ['Axis'] })).error, /unknown account "Axis".*Salary account/);
  assert.match((await tools.call('spend_summary', { from: '2026-02-30' })).error, /not a real date/);
  assert.match((await tools.call('spend_summary', { from: '2026-03-01', to: '2026-01-01' })).error, /after/);
  assert.match((await tools.call('nope')).error, /unknown tool/);
});

test('search_transactions: rows, count and totals of all matches; order and limit', async () => {
  const { tools } = setup();
  const s = await tools.call('search_transactions', { text: 'swiggy' });
  assert.deepEqual(s.rows.map((r) => [r.date, r.amount_paise, r.amount]), [['2026-03-03', -61000, '-₹610.00'], ['2026-01-10', -45000, '-₹450.00']]);
  assert.deepEqual([s.count, s.out_paise, s.out, s.in_paise], [2, 106000, '₹1,060.00', 0]);
  const big = await tools.call('search_transactions', { order: 'amount', limit: 1, direction: 'out' });
  assert.equal(big.rows.length, 1);
  assert.equal(big.rows[0].amount_paise, -2500000);
  assert.equal(big.truncated, true);
  assert.ok(big.count > 1);
  assert.equal(tools.evidence.get(big.evidence_id).result.rows.length, big.count, 'evidence keeps every match');
  const range = await tools.call('search_transactions', { min_paise: 50000, max_paise: 600000, from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(range.rows.map((r) => r.narration).sort(), ['AMAZON PAY INDIA', 'CC BILL PAYMENT XX9876', 'PAYMENT RECEIVED THANK YOU']);
  const lit = await tools.call('search_transactions', { text: '100%_' });   // LIKE wildcards are literal
  assert.match(lit.note, /Search again by category/, 'no match is not the same as nothing spent');
  assert.equal(lit.count, 0);
});

test('run_sql: guarded, with a rupee column next to each *_paise column', async () => {
  const { tools } = setup();
  const r = await tools.call('run_sql', { sql: `SELECT category, SUM(out_paise) AS spent_paise FROM v_monthly_category
    WHERE category_group = 'Food & drink' GROUP BY category HAVING spent_paise > 0` });
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual(r.columns, ['category', 'spent_paise', 'spent']);
  assert.deepEqual(r.rows, [['Food delivery', EXPECT.foodDeliveryOut, '₹1,380.50']]);
  assert.match((await tools.call('run_sql', { sql: 'SELECT * FROM transactions' })).error, /views instead/);
  assert.deepEqual(withDisplayColumns(['amount_paise', 'amount'], [[100, 'x']]).columns, ['amount_paise', 'amount_inr', 'amount']);
  tools.close();
});

test('get_schema: views, categories, accounts, data range, today (IST); every example SQL passes the guard', async () => {
  const { tools } = setup();
  const s = await tools.call('get_schema');
  assert.deepEqual(s.views.map((v) => v.name), ['v_transactions', 'v_monthly_category', 'v_merchants', 'v_accounts',
    'v_capital_gains', 'v_holdings']);
  assert.ok(s.views[1].columns.includes('category_group'));
  assert.ok(s.categories_by_group['Food & drink'].includes('Food delivery'));
  assert.deepEqual([s.today, s.financial_year.label, s.data.first_date, s.data.last_date], ['2026-12-12', '2026-27', '2026-01-05', '2026-03-31']);
  for (const ex of EXAMPLE_SQL) {
    const r = await tools.call('run_sql', { sql: ex.sql });
    assert.equal(r.error, undefined, `${ex.question}: ${r.error}`);
  }
  const cats = await tools.call('list_categories');
  assert.ok(cats.rows.every((c) => c.name && c.group && c.kind));
  assert.ok(cats.groups.includes('Food & drink'));
  const acc = await tools.call('list_accounts');
  assert.deepEqual(acc.rows.map((a) => [a.nickname, a.balance]), [['Salary account', '₹68,519.50'], ['Card', null]]);
  tools.close();
});

test('model view: at most maxRows rows, totals over all; evidence linked to the message; aggregates-only clients', async () => {
  const { db, tools } = setup({ maxRows: 2 });
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO conversations (id, created_at, updated_at) VALUES ('c_t', ?, ?)`).run(now, now);
  db.prepare(`INSERT INTO messages (id, conversation_id, role, status, created_at) VALUES ('m_t', 'c_t', 'assistant', 'streaming', ?)`).run(now);
  const r = await tools.call('spend_summary', { group_by: 'merchant' }, { conversationId: 'c_t', messageId: 'm_t' });
  assert.equal(r.rows.length, 2);
  assert.equal(r.truncated, true);
  assert.match(r.note, /showing 2 of 6/);
  assert.equal(r.total_paise, EXPECT.spendOutAll);
  const ev = tools.evidence.get(r.evidence_id);
  assert.deepEqual([ev.conversation_id, ev.message_id, ev.result.rows.length, ev.tool], ['c_t', 'm_t', 6, 'spend_summary']);
  const stray = await tools.call('list_accounts', {}, { conversationId: 'c_zz', messageId: 'm_zz', client: 'outside' });
  const sev = tools.evidence.get(stray.evidence_id);
  assert.deepEqual([sev.conversation_id, sev.message_id, sev.client], [null, null, 'outside']);
  const blocked = await tools.call('search_transactions', { text: 'swiggy' }, { rowsAllowed: false });
  assert.match(blocked.error, /aggregates/);
  assert.equal((await tools.call('spend_summary', {}, { rowsAllowed: false })).error, undefined);
});

test('an empty text, category or account is no filter (the model sends "" when the question names none)', async () => {
  const db = chatDb().db;
  const t = createFinanceTools({ db });
  const r = await t.call('search_transactions', { text: '', category: ' ', account: '', direction: 'out', order: 'amount', limit: 1 });
  assert.equal(r.error, undefined);
  assert.equal(r.rows[0].amount, '-₹25,000.00');
  t.close();
});
