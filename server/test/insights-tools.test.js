// The spending_review, subscriptions and anomalies tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createFinanceTools } from '../src/chat/tools/index.js';
import { chatDb } from './chat-fixtures.js';

const NOW = Date.parse('2026-12-11T20:00:00Z');
const setup = () => createFinanceTools({ db: chatDb().db, now: () => NOW });

test('spending_review: the last full month vs the months before, with evidence', async () => {
  const tools = setup();
  const r = await tools.call('spending_review', {});
  assert.ok(r.evidence_id);
  assert.equal(r.period, '2026-03');
  assert.deepEqual(r.compared_with, { from: '2026-01', to: '2026-02', months: 2 });
  const food = r.rows.find((c) => c.category === 'Food delivery');
  assert.deepEqual([food.amount_paise, food.average_paise, food.observation], [61000, 38525, false]);   // +₹224.75: under the floor
  const rent = r.observations.find((o) => o.category === 'Rent');
  assert.equal(rent.amount, '₹25,000.00');
  assert.match(rent.text, /new this month/);
  assert.equal(r.rows.some((c) => c.category === 'Credit card bill'), false, 'card-bill payments are not spending');
  const stored = tools.evidence.get(r.evidence_id);
  assert.equal(stored.tool, 'spending_review');

  const jan = await tools.call('spending_review', { period: '2026-01' });
  assert.equal(jan.compared_with, null);
  assert.match((await tools.call('spending_review', { period: '2025-06' })).error, /outside your data \(2026-01 to 2026-03\)/);
  assert.match((await tools.call('spending_review', { compare_months: 40 })).error, /bad arguments: compare_months/);
});

test('subscriptions: a single Subscriptions charge is possibly yearly; active_only filters', async () => {
  const tools = setup();
  const r = await tools.call('subscriptions', {});
  assert.deepEqual(r.rows, []);
  assert.deepEqual(r.possibly_yearly.map((s) => [s.merchant, s.typical]), [['NETFLIX', '₹649.00']]);
  assert.equal(r.as_of, '2026-03-31');
  assert.match(r.note, /as_of/);
  assert.equal((await tools.call('subscriptions', { active_only: true })).possibly_yearly.length, 1);
});

test('anomalies: none in the small ledger; range checked; refused for aggregates-only clients', async () => {
  const tools = setup();
  const r = await tools.call('anomalies', { from: '2026-01-01' });
  assert.deepEqual([r.rows, r.duplicates, r.unusual_amounts, r.from], [[], 0, 0, '2026-01-01']);
  assert.match(r.note, /No duplicate/);
  assert.match((await tools.call('anomalies', { from: '2026-03-01', to: '2026-01-01' })).error, /after/);
  assert.match((await tools.call('anomalies', {}, { rowsAllowed: false })).error, /limited to aggregates/);
  assert.equal((await tools.call('subscriptions', {}, { rowsAllowed: false })).error, undefined);
});

test('an empty database: a clear error, not a crash', async () => {
  const tools = createFinanceTools({ db: openDb(':memory:'), now: () => NOW });
  for (const name of ['spending_review', 'subscriptions', 'anomalies']) {
    assert.match((await tools.call(name, {})).error, /no transactions yet/, name);
  }
});
