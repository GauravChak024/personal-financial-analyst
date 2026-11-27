// Categorisation over the HTTP API, with a fake worker.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerError } from '../src/lib/errors.js';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { fakeWorker, fileBytes, FILES, syntheticReady, truth, truthFor } from './import-fixtures.js';
import { fakeCategoriser } from './categ-fixtures.js';

const skip = syntheticReady();
let server, base, db, cat, worker;
const acct = {};

before(async () => {
  if (skip) return;
  const cfg = structuredClone(loadConfig());
  cfg.import = { uploadsDir: mkdtempSync(join(tmpdir(), 'pfa-categ-')) };
  db = openDb(':memory:');
  cat = fakeCategoriser();
  worker = Object.assign(fakeWorker(), cat);   // one object: the import and categoriser fakes
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker });
  server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
});
after(() => server?.close());

const api = async (path, { method = 'GET', body } = {}) => {
  const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};
const upload = async (key, accountKey) => {
  const fd = new FormData();
  fd.append('account_id', String(acct[accountKey]));
  fd.append('file', new Blob([fileBytes(key)]), FILES[key]);
  return (await fetch(`${base}/api/imports`, { method: 'POST', body: fd })).json();
};
const settle = () => api('/api/categorise/run', { method: 'POST', body: { wait: true } });   // runs after queued runs
const catId = async (name) => (await api('/api/categories')).body.find((c) => c.name === name).id;
const rowsBy = (sql, ...a) => db.prepare(sql).all(...a);
const truthCat = new Map(truth().map((t) => [`${t.when.slice(0, 10)}|${t.amount_paise}|${t.narration}`, t.category]));
const truthOf = (r) => truthCat.get(`${r.date}|${r.amount_paise}|${r.narration}`);

test('defaults: Indian categories, groups and system categories', { skip }, async () => {
  const list = (await api('/api/categories')).body;
  for (const name of new Set(truth().map((t) => t.category))) assert.ok(list.some((c) => c.name === name), name);
  assert.equal(list.find((c) => c.name === 'Food delivery').parent_name, 'Food & drink');
  assert.equal(list.find((c) => c.name === 'Transfer').system_key, 'transfer');
});

test('cascade after import: transfers, your rules, then the worker; LLM answers wait for review at first', { skip }, async () => {
  const rent = await catId('Rent');
  const r = await api('/api/rules', { method: 'POST', body: { counterparty: 'ramesh kulkarni', direction: 'debit', category_id: rent } });
  assert.equal(r.status, 201);
  for (const [k, bank, type, nickname, last4] of [['hdfc', 'HDFC', 'savings', 'HDFC', '4821'], ['sbi', 'SBI', 'savings', 'SBI', '7730'],
    ['canara', 'Canara', 'savings', 'Canara', '1906'], ['cc', 'HDFC', 'credit_card', 'Card', '4321']]) {
    acct[k] = (await api('/api/accounts', { method: 'POST', body: { bank, type, nickname, last4 } })).body.id;
  }
  for (const [k, a] of [['hdfc1', 'hdfc'], ['hdfc2', 'hdfc'], ['sbi', 'sbi'], ['canara', 'canara']]) assert.equal((await upload(k, a)).status, 'committed');
  const cc = await upload('cc', 'cc');
  const e = truthFor('cc');
  const totals = { debits_paise: e.filter((x) => x.amount_paise < 0).reduce((s, x) => s - x.amount_paise, 0),
    credits_paise: e.filter((x) => x.amount_paise > 0).reduce((s, x) => s + x.amount_paise, 0) };
  assert.equal((await api(`/api/imports/${cc.id}/commit`, { method: 'POST', body: { statement_totals: totals } })).body.status, 'committed');
  await settle();

  const rows = rowsBy('SELECT * FROM v_transactions');
  assert.equal(rows.length, truth().length);
  // Stage 0: every transfer row is Transfer or Credit card bill, exactly as in the truth.
  for (const t of rows.filter((x) => x.is_transfer)) assert.equal(t.category, truthOf(t), t.narration);
  // Stage 1: the rent rule.
  const rentRows = rows.filter((t) => t.counterparty === 'RAMESH KULKARNI');
  assert.deepEqual(rentRows.map((t) => [t.category, t.category_source, t.needs_review]), Array(12).fill(['Rent', 'rule', 0]));
  // Stages 2–3: the fake LLM answered the rest, but with no labels yet every LLM answer waits for review.
  const llm = rows.filter((t) => t.category_source === 'llm');
  assert.equal(llm.length, truth().length - rows.filter((t) => t.category_source === 'rule').length);
  assert.ok(llm.every((t) => t.needs_review === 1));
  assert.ok(cat.calls.categorize.every((c) => c.use_llm && c.llm.base_url.startsWith('http://127.0.0.1:')));
  assert.ok(cat.calls.categorize.every((c) => c.categories < 44), 'groups and transfer categories are not offered');
  const status = (await api('/api/categorise/status')).body;
  assert.equal(status.last_run.error, null);
});

test('review queue: grouped by counterparty, bulk fix writes labels and retrains', { skip }, async () => {
  const { body } = await api('/api/review?group=1');
  const swiggy = body.groups.find((g) => g.key === 'cp:SWIGGY');
  assert.ok(swiggy.count > 10);
  assert.equal(swiggy.suggestion.category_name, 'Food delivery');
  assert.equal(swiggy.suggestion.source, 'llm');

  const food = await catId('Food delivery');
  const fixed = await api('/api/review/fix', { method: 'POST', body: { ids: swiggy.ids, category_id: food } });
  assert.equal(fixed.body.fixed, swiggy.count);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM labels').get().n, swiggy.count);
  await settle();
  await api('/api/categorise/train', { method: 'POST' });
  assert.ok(cat.calls.train.length >= 1, 'retrained after the batch');
  assert.deepEqual(cat.calls.train.at(-1).shape,
    ['account_type', 'amount_paise', 'category_id', 'channel', 'counterparty', 'date', 'id', 'labelled_at', 'narration', 'upi_handle']);
  assert.equal((await api('/api/categorise/status')).body.train.last.ok, true);

  // A group can't be fixed into a group category, and unknown ids are refused.
  assert.equal((await api('/api/review/fix', { method: 'POST', body: { ids: [swiggy.ids[0]], category_id: await catId('Food & drink') } })).status, 400);
  assert.equal((await api('/api/review/fix', { method: 'POST', body: { ids: [999999], category_id: food } })).status, 400);
});

test('after 50 labels LLM answers above the threshold are accepted; low ones still wait', { skip }, async () => {
  // Accept every remaining suggestion group by group (simulating a review session), until ≥ 50 labels.
  let labels = db.prepare('SELECT COUNT(*) AS n FROM labels').get().n;
  for (const g of (await api('/api/review?group=1')).body.groups) {
    if (labels >= 60) break;
    if (!g.suggestion) continue;
    await api('/api/review/fix', { method: 'POST', body: { ids: g.ids, category_id: g.suggestion.category_id } });
    labels += g.count;
  }
  // The worker reports an LLM failure in its llm block: the run says so, and the rows wait unanswered.
  worker.llmError = 'LLM endpoint not reachable';
  const failed = (await api('/api/categorise/run', { method: 'POST', body: { wait: true, redo: true } })).body;
  worker.llmError = null;
  assert.equal(failed.llm_error, 'LLM endpoint not reachable');
  assert.ok(failed.unanswered > 0 && failed.llm === 0);
  // Fresh LLM answers for what is still waiting.
  const run = (await api('/api/categorise/run', { method: 'POST', body: { wait: true, redo: true } })).body;
  assert.ok(run.llm > 0, JSON.stringify(run));
  const waiting = rowsBy("SELECT narration, confidence FROM v_transactions WHERE category_source = 'llm' AND needs_review = 1");
  assert.ok(waiting.length > 0 && waiting.every((t) => /AMAZON/.test(t.narration) && t.confidence < 0.7));
  const accepted = rowsBy("SELECT * FROM v_transactions WHERE category_source = 'llm' AND needs_review = 0");
  assert.ok(accepted.every((t) => t.category === truthOf(t)));
});

test('a fix can become a rule; your own fixes are never overwritten', { skip }, async () => {
  const fuel = await catId('Fuel');
  const [row] = rowsBy("SELECT id FROM transactions WHERE narration LIKE 'HP PETROL%' ORDER BY date LIMIT 1");
  const r = await api('/api/review/fix', { method: 'POST', body: { ids: [row.id], category_id: fuel, rule: { narration_contains: 'HP PETROL', direction: 'debit' } } });
  assert.equal(r.body.rule.origin, 'fix');
  const petrol = rowsBy("SELECT category, category_source FROM v_transactions WHERE narration LIKE 'HP PETROL%'");
  assert.ok(petrol.every((t) => t.category === 'Fuel'));
  assert.equal(petrol.filter((t) => t.category_source === 'user').length, 1);

  // A rule that says otherwise doesn't touch the row you fixed.
  const shopping = await catId('Shopping');
  const bad = (await api('/api/rules', { method: 'POST', body: { narration_contains: 'HP PETROL', category_id: shopping, priority: 1 } })).body.rule;
  assert.equal(db.prepare('SELECT category_id FROM transactions WHERE id = ?').get(row.id).category_id, fuel);
  // Deleting that rule hands its rows back to the earlier rule.
  assert.equal((await api(`/api/rules/${bad.id}`, { method: 'DELETE' })).status, 204);
  await settle();
  assert.ok(rowsBy("SELECT category FROM v_transactions WHERE narration LIKE 'HP PETROL%'").every((t) => t.category === 'Fuel'));
  const rules = (await api('/api/rules')).body;
  assert.ok(rules.find((x) => x.narration_contains === 'HP PETROL').hits > 5);
});

test('training stores model versions; with an active model, model answers are used', { skip }, async () => {
  // Label everything categorised except the AMAZON rows (still waiting), so the fake trains a model (≥ 200 labels).
  const ids = rowsBy("SELECT id, category_id FROM transactions WHERE category_id IS NOT NULL AND is_transfer = 0 AND narration NOT LIKE 'AMAZON%'");
  const byCat = new Map();
  for (const r of ids) byCat.set(r.category_id, [...(byCat.get(r.category_id) ?? []), r.id]);
  const groupIds = new Set(rowsBy('SELECT DISTINCT parent_id AS id FROM categories WHERE parent_id IS NOT NULL').map((r) => r.id));
  for (const [c, list] of byCat) if (!groupIds.has(c)) await api('/api/review/fix', { method: 'POST', body: { ids: list, category_id: c } });
  const t = (await api('/api/categorise/train', { method: 'POST' })).body;
  assert.equal(t.ok, true);
  assert.equal(t.promoted, true);
  const models = (await api('/api/categorise/models')).body;
  assert.equal(models.filter((m) => m.active).length, 1);
  assert.equal(models.find((m) => m.active).metrics.macro_f1, 0.9);
  // A redo now asks the model for the AMAZON rows: 0.55 is below 0.85, so they still wait, now as model answers.
  const run = (await api('/api/categorise/run', { method: 'POST', body: { wait: true, redo: true } })).body;
  assert.equal(run.model_version, models.find((m) => m.active).version);
  const amazon = rowsBy("SELECT category_source, needs_review FROM transactions WHERE narration LIKE 'AMAZON%'");
  assert.ok(amazon.length && amazon.every((x) => x.category_source === 'model' && x.needs_review === 1));
});

test('worker failure: rows wait unanswered and the run reports why; aggregates-only provider gets no narrations', { skip }, async () => {
  db.prepare("UPDATE transactions SET category_id = NULL, category_source = NULL, needs_review = 0 WHERE narration LIKE 'AMAZON%'").run();
  worker.failCategorize = new WorkerError('AI worker is not reachable', 'worker_unavailable', 503);
  const run = (await api('/api/categorise/run', { method: 'POST', body: { wait: true } })).body;
  worker.failCategorize = null;
  assert.match(run.error, /worker_unavailable/);
  assert.ok(run.unanswered > 0);
  assert.ok(rowsBy("SELECT needs_review FROM transactions WHERE narration LIKE 'AMAZON%'").every((r) => r.needs_review === 1));

  const { body: cloud } = await api('/api/settings/providers', { method: 'POST', body: { name: 'Cloud', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'm' } });
  await api('/api/settings/roles/categorisation', { method: 'PUT', body: { provider_id: cloud.id, model: 'm' } });
  const run2 = (await api('/api/categorise/run', { method: 'POST', body: { wait: true } })).body;
  assert.match(run2.llm_skipped, /aggregates only/);
  assert.equal(cat.calls.categorize.at(-1).use_llm, false);
  assert.equal(cat.calls.categorize.at(-1).llm, null, 'no provider details or key sent');
});

test('categories: add, rename, merge re-points rows/rules/labels, delete rules', { skip }, async () => {
  const food = await catId('Food & drink');
  const add = await api('/api/categories', { method: 'POST', body: { name: 'Snacks', parent_id: food } });
  assert.equal(add.status, 201);
  assert.equal(add.body.kind, 'expense');
  assert.equal((await api('/api/categories', { method: 'POST', body: { name: 'snacks' } })).status, 400, 'names are unique, any case');
  assert.equal((await api(`/api/categories/${add.body.id}`, { method: 'PUT', body: { name: 'Snacks & tea' } })).body.name, 'Snacks & tea');
  const nested = await api('/api/categories', { method: 'POST', body: { name: 'Deep', parent_id: await catId('Groceries') } });
  assert.equal(nested.status, 400, 'one level of nesting');

  // Merge Restaurants into the new category: rows, labels and rules follow.
  const rest = await catId('Restaurants');
  const before = { rows: db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?').get(rest).n,
    labels: db.prepare('SELECT COUNT(*) AS n FROM labels WHERE category_id = ?').get(rest).n };
  assert.ok(before.rows > 0);
  await api('/api/rules', { method: 'POST', body: { narration_contains: 'SOCIAL BANDRA', category_id: rest } });
  const merged = await api(`/api/categories/${rest}/merge`, { method: 'POST', body: { into_id: add.body.id } });
  assert.equal(merged.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?').get(add.body.id).n, before.rows);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM labels WHERE category_id = ?').get(add.body.id).n, before.labels);
  assert.ok((await api('/api/rules')).body.some((r) => r.narration_contains === 'SOCIAL BANDRA' && r.category_id === add.body.id));

  // Delete: refused while in use, allowed with move_to; system categories stay.
  assert.equal((await api(`/api/categories/${add.body.id}`, { method: 'DELETE' })).status, 400);
  assert.equal((await api(`/api/categories/${add.body.id}?move_to=${await catId('Food delivery')}`, { method: 'DELETE' })).status, 204);
  assert.equal((await api(`/api/categories/${await catId('Transfer')}`, { method: 'DELETE' })).status, 400);
  assert.equal((await api(`/api/categories/${await catId('Transfer')}`, { method: 'PUT', body: { name: 'Self transfer' } })).body.name, 'Self transfer');
  const empty = (await api('/api/categories', { method: 'POST', body: { name: 'Unused' } })).body;
  assert.equal((await api(`/api/categories/${empty.id}`, { method: 'DELETE' })).status, 204);
});
