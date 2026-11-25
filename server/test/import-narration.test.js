// Steps 5–7 (pure parts): transaction hashes, narration parsing against the synthetic truth, transfer matching.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { txnHashes } from '../src/import/dedupe.js';
import { parseNarration } from '../src/import/narration.js';
import { planTransfers } from '../src/import/transfers.js';
import { syntheticReady, truth } from './import-fixtures.js';

const skip = syntheticReady();

test('transaction hash: overlap-safe, wrap-insensitive, and keeps true same-day duplicates apart', () => {
  const row = { date: '2026-02-07', amount_paise: -124900, balance_paise: null, narration: 'SOCIAL BANDRA MUMBAI' };
  const [a, b] = txnHashes(4, [row, { ...row }]);
  assert.notEqual(a, b, 'two identical rows in one file are both kept');
  assert.deepEqual(txnHashes(4, [row, row]), [a, b], 'the same file hashes the same way again');
  assert.equal(txnHashes(4, [{ ...row, narration: 'SOCIAL BANDRA  MUM BAI' }])[0], a, 'whitespace differences ignored');
  assert.notEqual(txnHashes(5, [row])[0], a, 'account is part of the key');
});

test('narration styles from the three banks', () => {
  assert.deepEqual(parseNarration('UPI-RAMESH KULKARNI-rameshk@okaxis-SBIN0000196-500007006514-RENT'),
    { channel: 'UPI', counterparty: 'RAMESH KULKARNI', upi_handle: 'rameshk@okaxis', ref: '500007006514' });
  assert.deepEqual(parseNarration('UPI/DR/500007064352/DMART/HDFC/dmart@icici/Payment'),
    { channel: 'UPI', counterparty: 'DMART', upi_handle: 'dmart@icici', ref: '500007064352' });
  assert.deepEqual(parseNarration('UPI/500007064352/DR/DMART/HDFC/dmart@icici'),
    { channel: 'UPI', counterparty: 'DMART', upi_handle: 'dmart@icici', ref: '500007064352' });
  assert.deepEqual(parseNarration('NEFT CR-CITI0000001-ACME TECHNOLOGIES PVT LTD-SALARY APR 2025'),
    { channel: 'NEFT', counterparty: 'ACME TECHNOLOGIES PVT LTD', upi_handle: null, ref: null });
  assert.equal(parseNarration('NEFT DR-SBIN0004567-ARJUN MEHTA-NETBANK, MUM-N007021933').ref, 'N007021933');
  assert.deepEqual(parseNarration('ACH DR/SBI HOME LOAN/HL40021'),
    { channel: 'NACH', counterparty: 'SBI HOME LOAN', upi_handle: null, ref: 'HL40021' });
  assert.equal(parseNarration('ATM WDL/S1CN1884/CANARA BANK MUMBAI').ref, 'S1CN1884');
  assert.equal(parseNarration('SB INT.PD UPTO 30-06-2025').channel, 'INTEREST');
  assert.equal(parseNarration('NETFLIX.COM MUMBAI', { accountType: 'credit_card' }).channel, 'CARD');
  assert.equal(parseNarration('SOMETHING ELSE').channel, 'OTHER');
});

test('every synthetic narration: channel, and counterparty/ref where the narration carries them', { skip }, () => {
  const all = truth();
  const types = { hdfc_cc: 'credit_card' };
  let checked = 0;
  for (const t of all) {
    const p = parseNarration(t.narration, { accountType: types[t.account] ?? 'savings' });
    assert.equal(p.channel, t.channel, `${t.txn_id} ${t.narration}`);
    if (['UPI', 'NEFT', 'IMPS'].includes(t.channel)) {
      assert.equal(p.counterparty, t.counterparty, `${t.txn_id} ${t.narration}`);
      checked++;
    }
    if (['UPI', 'IMPS'].includes(t.channel)) assert.equal(p.ref, t.ref, `${t.txn_id} ${t.narration}`);
    if (t.channel === 'UPI') assert.match(p.upi_handle, /@/);
  }
  assert.ok(checked > 200, `checked ${checked} counterparties`);
});

const ACCTS = [{ id: 1, type: 'savings', last4: '4821' }, { id: 2, type: 'savings', last4: '7730' },
  { id: 3, type: 'savings', last4: '1906' }, { id: 4, type: 'credit_card', last4: '4321' }];
const r = (id, account_id, date, amount_paise, narration, ref = null) => ({ id, account_id, date, amount_paise, narration, ref });

test('transfers: paired by amount + date + a tying signal, never by amount alone', () => {
  const plan = planTransfers([
    r(1, 1, '2025-04-03', -3000000, 'NEFT DR-SBIN0004567-ARJUN MEHTA-NETBANK, MUM-N007021933'),
    r(2, 2, '2025-04-03', 3000000, 'NEFT/007021933/ARJUN MEHTA/HDFC0001234/SELF TRANSFER'),
    r(3, 1, '2025-04-04', -50000, 'UPI-FRIEND-f@ybl-HDFC0000001-500000000001-DINNER'),
    r(4, 3, '2025-04-04', 50000, 'UPI/500000000999/CR/OTHER FRIEND/YESB/o@ybl'),          // same amount, unrelated
    r(5, 1, '2025-05-05', -1234500, 'CC 000452XXXXXX4321 AUTOPAY SI-TAD'),
    r(6, 4, '2025-05-05', 1234500, 'PAYMENT RECEIVED - AUTOPAY THANK YOU'),
    r(7, 1, '2025-04-15', -1200000, 'IMPS-500007085639-ARJUN MEHTA-CNRB-XXXXXXXX1906-SELF'),   // other leg not imported
    r(8, 4, '2025-06-01', 99900, 'AMAZON REFUND'),                                            // a refund, not a payment
  ], ACCTS);
  assert.deepEqual(plan.pairs.sort(), [[1, 2], [5, 6]]);
  assert.deepEqual(plan.singles, [7]);
});

test('transfers: legs more than 3 days apart are not paired', () => {
  const plan = planTransfers([r(1, 1, '2025-04-01', -100000, 'IMPS-500000000001-ME-SELF'),
    r(2, 2, '2025-04-06', 100000, 'IMPS/P2A/500000000001/ME/SELF')], ACCTS);
  assert.deepEqual(plan.pairs, []);
  assert.deepEqual(plan.singles, [1, 2]);
});
