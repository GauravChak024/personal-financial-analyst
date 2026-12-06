// The spending review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastFullMonth, spendingReview } from '../src/insights/review.js';
import { detectSubscriptions } from '../src/insights/subscriptions.js';
import { answers, syntheticReady } from './import-fixtures.js';
import { row, syntheticRows } from './insights-fixtures.js';

test('last full month follows the data, not the calendar', () => {
  assert.equal(lastFullMonth('2026-03-31'), '2026-03');
  assert.equal(lastFullMonth('2026-03-15'), '2026-02');
  assert.equal(lastFullMonth('2024-02-29'), '2024-02');
});

test('a month vs its trailing average: floor, sorting, new merchants, transfers left out', () => {
  const rows = [
    ...['2026-01', '2026-02', '2026-03'].map((m) => row(`${m}-10`, -300000, 'SWIGGY', 'Food delivery')),
    row('2026-04-10', -450000, 'SWIGGY', 'Food delivery'),                 // +₹1,500, +50%: an observation
    ...['2026-01', '2026-02', '2026-03'].map((m) => row(`${m}-12`, -100000, 'DMART', 'Groceries')),
    row('2026-04-12', -140000, 'DMART', 'Groceries'),                      // +₹400: under the ₹500 floor
    ...['2026-01', '2026-02', '2026-03'].map((m) => row(`${m}-15`, -1000000, 'HP PETROL', 'Fuel')),
    row('2026-04-15', -1150000, 'HP PETROL', 'Fuel'),                      // +₹1,500 but +15%: under 20%
    row('2026-04-20', -80000, 'NEW CAFE', 'Restaurants'),                  // new category and new merchant
    row('2026-04-03', -3000000, 'SELF', 'Transfer', { is_transfer: true, category_kind: 'transfer' }),
    row('2026-04-30', 5000000, 'SALARY', 'Salary'),
  ];
  const r = spendingReview(rows, { compareMonths: 6 });
  assert.equal(r.period, '2026-04');
  assert.deepEqual(r.compared_with, { from: '2026-01', to: '2026-03', months: 3 });
  assert.deepEqual(r.rows.map((c) => c.category), ['Food delivery', 'Fuel', 'Restaurants', 'Groceries']);
  assert.deepEqual(r.observations.map((o) => o.category), ['Food delivery', 'Restaurants']);
  const food = r.observations[0];
  assert.equal(food.change_paise, 150000);
  assert.equal(food.change_pct, 50);
  assert.equal(food.text, 'Food delivery: ₹4,500.00 in 2026-04 vs an average of ₹3,000.00 over the previous 3 months (+₹1,500.00, +50%)');
  assert.match(r.observations[1].text, /new this month/);
  assert.deepEqual(r.new_merchants.map((m) => [m.merchant, m.amount_paise]), [['NEW CAFE', 80000]]);
  assert.equal(r.total_paise, 450000 + 140000 + 1150000 + 80000);
});

test('no earlier months: a note, no observations', () => {
  const r = spendingReview([row('2026-01-10', -300000, 'SWIGGY', 'Food delivery'), row('2026-01-31', -1000, 'X')]);
  assert.equal(r.compared_with, null);
  assert.match(r.note, /No earlier months/);
  assert.deepEqual(r.observations, []);
});

test('synthetic year: March 2026 matches the truth computed independently', { skip: syntheticReady() }, () => {
  const rows = syntheticRows();
  const r = spendingReview(rows, { subscriptions: detectSubscriptions(rows) });
  assert.equal(r.period, '2026-03');
  const byMonth = answers().spend_by_month_category;
  const months = ['2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02'];
  for (const c of r.rows) {
    assert.equal(c.amount_paise, byMonth['2026-03'][c.category] ?? 0, c.category);
    const avg = Math.round(months.reduce((s, m) => s + (byMonth[m][c.category] ?? 0), 0) / 6);
    assert.equal(c.average_paise, avg, c.category);
  }
  assert.deepEqual(r.subscriptions.active.sort(), ['NETFLIX COM MUMBAI', 'SPOTIFY INDIA MUMBAI']);
  assert.equal(r.subscriptions.monthly_paise, 79900 + 11900);
});
