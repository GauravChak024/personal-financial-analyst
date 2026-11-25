// Values and LayoutProfile application, checked row by row against the synthetic ground truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDate, parseMoney } from '../src/import/values.js';
import { applyProfile, moveHeader, ProfileError } from '../src/import/profile-apply.js';
import { FILES, LAYOUT_OF, PROFILES, readRows, syntheticReady, truth, truthFor } from './import-fixtures.js';

const skip = syntheticReady();

test('money strings become exact paise', () => {
  const p = (s) => parseMoney(s)?.paise;
  assert.equal(p('112400.00'), 11240000);
  assert.equal(p('1,12,400.00'), 11240000);
  assert.equal(p('1,386.5'), 138650);
  assert.equal(p('21350'), 2135000);
  assert.equal(p('-25000.75'), -2500075);
  assert.equal(p('(1,234.00)'), -123400);
  assert.equal(p('₹ 99.9'), 9990);
  assert.equal(p('0.10'), 10);
  assert.deepEqual(parseMoney('2800.00 Dr'), { paise: 280000, suffix: 'DR' });
  assert.deepEqual(parseMoney('2800.00Cr'), { paise: 280000, suffix: 'CR' });
  assert.equal(p('12.345'), undefined, 'more than 2 decimals is refused, not rounded');
  assert.equal(p('12.3400'), 1234);
  assert.equal(p('abc'), undefined);
  assert.equal(p('1.2e5'), undefined);
  // Floating point would get this wrong: 0.29 * 100 = 28.999…
  assert.equal(p('0.29'), 29);
});

test('dates read with the profile format, plus native Excel ISO dates', () => {
  assert.deepEqual(parseDate('01/04/25', '%d/%m/%y'), { date: '2025-04-01', time: null });
  assert.deepEqual(parseDate('5 Jan 2026', '%d %b %Y'), { date: '2026-01-05', time: null });
  assert.deepEqual(parseDate('02-04-2025 14:25:25', '%d-%m-%Y %H:%M:%S'), { date: '2025-04-02', time: '14:25:25' });
  assert.deepEqual(parseDate('2025-04-02', '%d/%m/%Y'), { date: '2025-04-02', time: null }, 'native Excel date');
  assert.equal(parseDate('31/02/2025', '%d/%m/%Y'), null, 'not a real date');
  assert.equal(parseDate('Date', '%d/%m/%y'), null);
  assert.equal(parseDate('01/04/25', '%d/%m/%Y'), null, 'wrong format is not guessed');
});

test('a profile naming a column the header lacks is refused with every problem listed', () => {
  const rows = [['Date', 'Narration', 'Amount'], ['01/04/25', 'X', '1.00']];
  const bad = { ...PROFILES.a, header_line: 1 };
  assert.throws(() => applyProfile(rows, bad), (e) => e instanceof ProfileError
    && /debit_column/.test(e.message) && /credit_column/.test(e.message) && /balance_column/.test(e.message));
  assert.throws(() => applyProfile(rows, { ...bad, date_format: '%m/%d/%Y' }), /date_format/);
});

test('a known layout still fits when its header moved to another line', () => {
  const header = ['Date', 'Narration', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'];
  const profile = { ...PROFILES.a, header_line: 3, date_column: 'Date', narration_column: 'Narration', debit_column: header[2], credit_column: header[3], balance_column: header[4] };
  assert.equal(moveHeader([['Bank'], ['Address'], header], profile), profile);
  assert.equal(moveHeader([header], profile).header_line, 1);
  assert.equal(moveHeader([['Something else']], profile), profile, 'no such header: applyProfile then says what is missing');
});

test('continuation rows, footers, opening-balance rows and failing rows', () => {
  const rows = [
    ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
    ['01 Apr 2025', null, null, null, '1000.00'],                 // opening balance (B/F)
    ['02 Apr 2025', 'UPI/DR/123/SHOP/YESB/sh', '100.00', null, '900.00'],
    [null, 'op@ybl/Payment', null, null, null],                    // wrapped narration
    [],
    ['03 Apr 2025', 'BROKEN', 'abc', null, '800.00'],             // failing: amount unreadable
    ['04 Apr 2025', 'BOTH', '1.00', '2.00', '801.00'],            // failing: both sides filled
    ['This is a computer generated statement.'],                  // footer
  ];
  const profile = { ...PROFILES.b, header_line: 1, date_column: 'Date' };
  const r = applyProfile(rows, profile);
  assert.deepEqual(r.opening, { line: 2, page: null, date: '2025-04-01', balance_paise: 100000 });
  assert.equal(r.txns.length, 1);
  assert.equal(r.txns[0].narration, 'UPI/DR/123/SHOP/YESB/shop@ybl/Payment');
  assert.equal(r.txns[0].amount_paise, -10000);
  assert.deepEqual(r.errors.map((e) => [e.line, e.reason]), [[6, 'amount is not a number'], [7, 'both debit and credit are filled']]);
  assert.deepEqual(r.skipped.map((s) => s.line), [8]);
  assert.equal(r.blank, 1);
  assert.equal(r.continuation, 1);
});

for (const key of Object.keys(FILES)) {
  test(`synthetic ${key} (layout ${LAYOUT_OF[key]}): every row matches the truth`, { skip }, () => {
    const rows = readRows(FILES[key]);
    const r = applyProfile(rows, PROFILES[LAYOUT_OF[key]]);
    const expected = truthFor(key, truth());
    assert.equal(r.errors.length, 0, JSON.stringify(r.errors.slice(0, 3)));
    assert.equal(r.txns.length, expected.length);
    r.txns.forEach((t, i) => {
      const e = expected[i];
      const msg = `line ${t.line} vs ${e.txn_id}`;
      assert.equal(t.date, e.when.slice(0, 10), msg);
      assert.equal(t.amount_paise, e.amount_paise, msg);
      assert.equal(t.balance_paise, e.balance_paise, msg);
      assert.equal(t.narration, e.narration, msg);
    });
    if (key === 'canara') assert.equal(r.skipped.length, 2, 'two footer lines');
    if (key === 'sbi') assert.ok(r.continuation > 0, 'wrapped narrations were joined');
  });
}
