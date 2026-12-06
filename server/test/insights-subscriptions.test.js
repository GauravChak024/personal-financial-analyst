// Subscriptions and recurring payments.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { robustZ } from '../src/insights/stats.js';
import { addMonths, shiftMonth } from '../src/lib/dates.js';
import { detectSubscriptions } from '../src/insights/subscriptions.js';
import { merchantKey, merchantLabel } from '../src/insights/merchant.js';
import { syntheticReady, answers } from './import-fixtures.js';
import { monthly, row, syntheticRows } from './insights-fixtures.js';

test('synthetic year: the planted subscriptions, price rise and yearly charge', { skip: syntheticReady() }, () => {
  const out = detectSubscriptions(syntheticRows());
  assert.equal(out.as_of, '2026-03-31');
  const subs = out.subscriptions.filter((s) => s.kind === 'subscription');
  assert.deepEqual(subs.map((s) => s.merchant).sort(), ['NETFLIX COM MUMBAI', 'SPOTIFY INDIA MUMBAI']);
  const truthRise = answers().subscriptions.find((s) => s.merchant === 'NETFLIX').price_rise;
  const netflix = subs.find((s) => s.merchant.startsWith('NETFLIX'));
  assert.equal(netflix.interval, 'monthly');
  assert.equal(netflix.charges, 12);
  assert.deepEqual({ from: netflix.price_rise.from_paise, to: netflix.price_rise.to_paise, month: netflix.price_rise.month }, truthRise);
  assert.equal(netflix.typical_paise, 79900);
  assert.equal(netflix.next_expected, '2026-04-12');
  assert.equal(netflix.active, true);
  const spotify = subs.find((s) => s.merchant.startsWith('SPOTIFY'));
  assert.equal(spotify.price_rise, null);
  assert.equal(spotify.monthly_paise, 11900);
  assert.equal(out.subscriptions_monthly_paise, 79900 + 11900);
  assert.deepEqual(out.possibly_yearly.map((s) => [s.merchant, s.typical_paise, s.interval]), [['AMAZON PRIME MEMBERSHIP', 149900, 'possibly yearly']]);
  assert.match(out.possibly_yearly[0].note, /cannot prove a yearly cycle/);
  // the other recurring payments are found too, and none of them is a subscription
  const recurring = out.subscriptions.filter((s) => s.kind === 'recurring').map((s) => s.merchant).sort();
  assert.deepEqual(recurring, ['ELSS SIP', 'RAMESH KULKARNI', 'SBI HOME LOAN']);   // rent, home-loan EMI, SIP (truth's counterparties)
  assert.ok(!out.subscriptions.some((s) => /SWIGGY|ZOMATO|AMAZON PAY|ARJUN/.test(s.merchant)), 'irregular merchants and transfers are not recurring');
});

test('a price change seen once is not a rise yet; the typical amount stays the old price', () => {
  const rows = [...monthly('2025-01-05', 5, -19900, 'SONY LIV'), row('2025-06-05', -29900, 'SONY LIV', 'Subscriptions')];
  const [s] = detectSubscriptions(rows).subscriptions;
  assert.equal(s.price_rise, null);
  assert.equal(s.typical_paise, 19900);
  assert.equal(s.last_paise, 29900);
});

test('weekly, quarterly and yearly cycles; inactive after 1.5 intervals', () => {
  const weekly = ['2026-01-02', '2026-01-09', '2026-01-16', '2026-01-23'].map((d) => row(d, -5000, 'MILKBASKET', 'Groceries'));
  const quarterly = ['2025-01-10', '2025-04-10', '2025-07-10'].map((d) => row(d, -99900, 'ACT FIBERNET', 'Mobile & internet'));
  const yearly = [row('2024-08-21', -149900, 'AMAZON PRIME', 'Subscriptions'), row('2025-08-20', -149900, 'AMAZON PRIME', 'Subscriptions')];
  const out = detectSubscriptions([...weekly, ...quarterly, ...yearly], { asOf: '2026-01-31' });
  const by = Object.fromEntries(out.subscriptions.map((s) => [s.merchant, s]));
  assert.equal(by.MILKBASKET.interval, 'weekly');
  assert.equal(by.MILKBASKET.monthly_paise, Math.round(5000 * 52 / 12));
  assert.equal(by.MILKBASKET.active, true);
  assert.equal(by['ACT FIBERNET'].interval, 'quarterly');
  assert.equal(by['ACT FIBERNET'].active, false, 'last charge 205 days before as_of');
  assert.equal(by['AMAZON PRIME'].interval, 'yearly');
  assert.equal(by['AMAZON PRIME'].next_expected, '2026-08-20');
  assert.equal(out.possibly_yearly.length, 0);
});

test('irregular gaps, varying amounts, two charges, transfers and money in are not subscriptions', () => {
  const rows = [
    ...['2026-01-03', '2026-01-09', '2026-02-20', '2026-03-01'].map((d) => row(d, -50000, 'CAFE', 'Restaurants')),   // irregular
    ...monthly('2025-06-01', 6, -100000, 'AMAZON', 'Shopping').map((r, i) => ({ ...r, amount_paise: -(50000 + i * 40000) })),   // amounts drift
    ...monthly('2025-06-01', 2, -9900, 'APPLE', 'Subscriptions'),   // too few
    ...monthly('2025-06-03', 6, -3000000, 'SELF TRANSFER', 'Transfer').map((r) => ({ ...r, is_transfer: true })),
    ...monthly('2025-06-01', 6, 11240000, 'SALARY', 'Salary'),
  ];
  const out = detectSubscriptions(rows);
  assert.deepEqual(out.subscriptions, []);
});

test('merchant keys fold reference numbers; labels drop them', () => {
  const a = { narration: 'UPI/500007064352/DR/DMART/HDFC/dmart@icici', counterparty: null };
  const b = { narration: 'UPI/500007099999/DR/DMART/HDFC/dmart@icici', counterparty: null };
  assert.equal(merchantKey(a), merchantKey(b));
  assert.equal(merchantKey({ narration: 'x', counterparty: 'Swiggy' }), 'SWIGGY');
  assert.equal(merchantLabel({ narration: 'NETFLIX.COM MUMBAI', counterparty: null }), 'NETFLIX COM MUMBAI');
  assert.equal(merchantLabel({ narration: 'ATM WDL/S1CN1234/CANARA BANK', counterparty: null }), 'ATM WDL CANARA BANK');
});

test('calendar and robust z helpers', () => {
  assert.equal(shiftMonth('2026-01', -2), '2025-11');
  assert.equal(shiftMonth('2025-12', 1), '2026-01');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(robustZ(5, [5, 5, 5]), null);
  assert.ok(robustZ(50000, [5000, 5000, 5000, 5000, 6000]) > 3.5);
});
