// CAS → MF transactions, FIFO lots, holdings.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WorkerError } from '../src/lib/errors.js';
import { CAS, CAS_LATER, FORM16, FORM16_BAD, FORM16_FLAGGED, PNL, PNL_BAD_TOTALS, fakeInvestWorker } from './invest-fixtures.js';
import { startTaxApp } from './tax-fixtures.js';

let app, db, worker, api, upload;
before(async () => {
  worker = fakeInvestWorker({
    'cas-1': CAS, 'cas-2': CAS_LATER, 'pnl-1': PNL, 'pnl-bad': PNL_BAD_TOTALS, 'f16-1': FORM16, 'f16-bad': FORM16_BAD, 'f16-flag': FORM16_FLAGGED,
    locked: new WorkerError('this PDF is password protected', 'password_protected', 400),
    down: new WorkerError('AI worker is not reachable', 'worker_unavailable', 503),
    garbled: { folios: [{ folio: 'x', schemes: [{ name: 'y', asset_class: 'crypto', transactions: [] }] }] },
  });
  app = await startTaxApp({ investWorker: worker });
  ({ db, api, upload } = app);
});
after(() => app.close());

const count = (sql, ...p) => db.prepare(sql).get(...p).n;

test('CAS before its pack is approved: stored, FIFO lots built but unclassified; approving classifies them', async () => {
  const { status, body } = await upload('CAS_Dec2026.pdf', 'cas-1');
  assert.equal(status, 201, JSON.stringify(body));
  assert.deepEqual([body.import.kind, body.import.status, body.transactions, body.transactions_added, body.holdings], ['cas', 'committed', 7, 7, 1]);
  assert.equal(body.import.file_hash, undefined, 'no file hash to the browser');
  assert.equal(count("SELECT COUNT(*) n FROM cg_lots WHERE source = 'mf_fifo'"), 3);
  assert.equal(count('SELECT COUNT(*) n FROM v_capital_gains WHERE gain_paise IS NULL'), 3);
  assert.match(db.prepare('SELECT note FROM cg_lots LIMIT 1').get().note, /no approved rules pack/);

  assert.equal((await api('/api/tax/rules/2025-26/approve', { method: 'POST' })).status, 200);
  const lots = db.prepare('SELECT name, head, gain_paise, expenses_paise FROM v_capital_gains ORDER BY id').all();
  assert.deepEqual(lots.map((l) => [l.head, l.gain_paise]), [['ltcg_112a', 2999750], ['ltcg_112a', 1249880], ['stcg_slab', 2000000]]);
  assert.equal(lots[1].expenses_paise, 120, 'STT on the sale day');

  const h = db.prepare('SELECT * FROM v_holdings').all();
  assert.deepEqual(h.map((x) => [x.scheme.slice(0, 12), x.units, x.cost_paise, x.unrealised_paise]),
    [['Parag Parikh', 50, 2750000, 1750000]]);
});

test('the same file again → 409; an overlapping later CAS adds only the new rows; holdings follow the latest', async () => {
  const again = await upload('CAS_Dec2026.pdf', 'cas-1');
  assert.deepEqual([again.status, again.body.code], [409, 'already_imported']);
  const later = await upload('cams_cas_apr.pdf', 'cas-2');
  assert.deepEqual([later.status, later.body.transactions, later.body.transactions_added], [201, 8, 1]);
  assert.equal(count('SELECT COUNT(*) n FROM mf_transactions'), 8);
  assert.equal(count("SELECT COUNT(*) n FROM cg_lots WHERE source = 'mf_fifo'"), 3, 'FIFO rebuilt, not duplicated');
  const h = db.prepare('SELECT * FROM v_holdings').all();
  assert.deepEqual([h.length, h[0].units, h[0].as_of, h[0].cost_paise], [1, 60, '2026-04-30', 2750000 + 900000]);
});

test('broker P&L: lots checked against the statement totals; a mismatch waits for review and counts once accepted', async () => {
  const ok = await upload('tax_pnl_2025-26.xlsx', 'pnl-1');
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.import.kind, ok.body.import.status, ok.body.lots], ['broker_pnl', 'committed', 3]);
  assert.ok(ok.body.import.checks.some((c) => c.name === 'engine stcg matches the statement' && c.ok));
  assert.equal(worker.calls.at(-1).llm.base_url, 'http://127.0.0.1:8090/v1', 'the categorisation-role model reads the P&L');

  const gains = (await api('/api/capital-gains?year=2025-26')).body;
  assert.deepEqual(gains.calc_input, { stcg_111a: 3000, ltcg_112a: 52496.3, stcg_slab: 20000, ltcg_other: 0 });
  assert.equal(gains.lots.find((l) => l.name === 'TCS').cost_used, '₹30,000.00', 'grandfathered');
  assert.equal(gains.exemption_112a.available, '₹1,25,000.00');
  assert.match(gains.pack_version, /^2025-26@/);

  const bad = await upload('pnl_again.xlsx', 'pnl-bad');
  assert.equal(bad.body.import.status, 'needs_review');
  assert.equal(worker.calls.at(-1).profile.sheet, 'Equity', 'the last P&L layout is offered for reuse');
  assert.equal((await api('/api/capital-gains?year=2025-26')).body.calc_input.stcg_111a, 3000, 'not counted while in review');
  assert.equal((await api(`/api/investments/imports/${bad.body.import.id}/accept`, { method: 'POST', body: {} })).status, 400);
  const acc = await api(`/api/investments/imports/${bad.body.import.id}/accept`, { method: 'POST', body: { note: 'broker summary includes charges' } });
  assert.deepEqual([acc.status, acc.body.status, acc.body.review_note], [200, 'committed', 'broker summary includes charges']);
  assert.equal((await api('/api/capital-gains?year=2025-26')).body.calc_input.stcg_111a, 9000);
  assert.equal((await api(`/api/investments/imports/${bad.body.import.id}/accept`, { method: 'POST', body: { note: 'again' } })).status, 400);

  assert.equal((await api(`/api/investments/imports/${bad.body.import.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await api('/api/capital-gains?year=2025-26')).body.calc_input.stcg_111a, 3000);
  assert.equal((await api('/api/capital-gains?year=2025')).status, 400);
});

test('Form 16: stored as a tax document; failed sum checks → needs_review', async () => {
  const ok = await upload('Form16_2025-26.pdf', 'f16-1');
  assert.deepEqual([ok.status, ok.body.import.kind, ok.body.import.status, ok.body.tax_year], [201, 'form16', 'committed', '2025-26']);
  const doc = db.prepare('SELECT fields_json FROM tax_docs').get();
  assert.equal(JSON.parse(doc.fields_json).part_a.tds_total_paise, 8000000);
  const bad = await upload('form-16 v2.pdf', 'f16-bad');
  assert.equal(bad.body.import.status, 'needs_review');
  assert.equal((await upload('form16 v3.pdf', 'f16-flag')).body.import.status, 'needs_review', 'the worker\'s own needs_review counts');
});

test('failures: protected files refused and not recorded; worker down and bad output recorded; retry allowed', async () => {
  const before = count('SELECT COUNT(*) n FROM investment_imports');
  const locked = await upload('cas_locked.pdf', 'locked');
  assert.deepEqual([locked.status, locked.body.code], [400, 'password_protected']);
  assert.equal(count('SELECT COUNT(*) n FROM investment_imports'), before);

  const down = await upload('cas_x.pdf', 'down');
  assert.deepEqual([down.status, down.body.import.status, down.body.import.error_code], [201, 'failed', 'worker_unavailable']);
  const retry = await upload('cas_x.pdf', 'down');
  assert.equal(retry.status, 201, 'a failed attempt does not block the same file');
  const garbled = await upload('cas_y.pdf', 'garbled');
  assert.deepEqual([garbled.body.import.status, garbled.body.import.error_code], ['failed', 'bad_worker_output']);
  assert.match(garbled.body.import.error, /asset_class/);

  assert.equal((await upload('statement.pdf', 'x')).status, 400, 'kind can\'t be guessed');
  assert.equal((await upload('statement.pdf', 'x', 'loan')).status, 400);
  assert.equal((await upload('holdings.xlsx', 'x', 'cas')).status, 400, 'a CAS is a PDF');
  const list = (await api('/api/investments/imports')).body;
  assert.ok(list.length >= 7 && list.every((i) => i.file_hash === undefined));
});
