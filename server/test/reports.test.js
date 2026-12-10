// The year-review job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { sectionsFor } from '../src/reports/sections.js';
import { chatDb, fakeAgent, workerWith } from './chat-fixtures.js';

function fakeWriter({ hangOn = null, failOn = null } = {}) {
  return {
    calls: [], aborted: [],
    async writeSection(body, { signal }) {
      this.calls.push(body);
      if (body.key === failOn) { const e = new Error('the model endpoint returned HTTP 500'); throw e; }
      if (body.key === hangOn) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => { this.aborted.push(body.key); reject(signal.reason); }, { once: true }));
      }
      return { markdown: `Written: ${body.title}.`, removed: body.key === 'spending' ? [{ figure: '₹9,999.00', sentence: 'x' }] : [], repaired: false };
    },
  };
}

async function startApp(reportClient) {
  const cfg = structuredClone(loadConfig());
  const { db } = chatDb();
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: workerWith(fakeAgent(), reportClient) });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;   // the Host check (http/security.js) compares against it
  const base = `http://127.0.0.1:${cfg.app.port}/api`;
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const until = async (fn) => { for (let i = 0; i < 300 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { db, app, call, until, reports: app.locals.reports, close: () => server.close() };
}

test('a year review runs every section: engines, then the writer; unavailable sections say why', async () => {
  const writer = fakeWriter();
  const s = await startApp(writer);
  try {
    await s.reports.service.resume();   // start-up with nothing to resume (main.js) must not block later starts
    const created = await s.call('POST', '/reports', { tax_year: '2025-26' });
    assert.equal(created.status, 201);
    await s.reports.service.idle();
    const { body: r } = await s.call('GET', `/reports/${created.body.id}`);
    assert.equal(r.status, 'done');
    assert.equal(r.progress, 100);
    assert.equal(r.sections.length, sectionsFor('2025-26').length);
    const byKey = Object.fromEntries(r.sections.map((x) => [x.key, x]));
    assert.match(byKey.tax.markdown, /^Not available: .*not approved/, 'no approved pack: said by code, no model call');
    assert.ok(byKey.tax.unavailable && byKey.capital_gains.unavailable);
    assert.deepEqual(writer.calls.map((c) => c.key), ['overview', 'spending', 'income', 'subscriptions', 'anomalies', 'review']);
    const spending = writer.calls[1];
    assert.equal(spending.tax_year, '2025-26');
    assert.equal(spending.llm.model, 'llm');
    assert.equal(spending.facts.results.length, 2);
    assert.ok(spending.facts.results[0].rows.length <= 12, 'rows capped for the writer');
    assert.ok(!('evidence_id' in spending.facts.results[0]));
    assert.ok(byKey.spending.evidence_ids.length === 2 && byKey.spending.evidence_ids.every((e) => /^e_/.test(e)));
    assert.match(r.report_md, /^# Year review 2025-26/);
    assert.match(r.report_md, /## Where the money went\n\nWritten: Where the money went\./);
    assert.match(r.report_md, /_Removed by the check: ₹9,999\.00_/);
    assert.match(r.report_md, /_Evidence: e_/);
    const list = (await s.call('GET', '/reports')).body;
    assert.equal(list.reports[0].sections, undefined);
    assert.equal(list.reports[0].sections_done, 8);
  } finally {
    s.close();
  }
});

test('cancel mid-way aborts the writer call and stops; delete removes it', async () => {
  const writer = fakeWriter({ hangOn: 'spending' });
  const s = await startApp(writer);
  try {
    const { body } = await s.call('POST', '/reports', { tax_year: '2025-26' });
    await s.until(() => writer.calls.some((c) => c.key === 'spending'));
    const c = await s.call('POST', `/reports/${body.id}/cancel`);
    assert.equal(c.body.status, 'cancelled');
    await s.reports.service.idle();
    assert.deepEqual(writer.aborted, ['spending']);
    assert.equal(writer.calls.length, 2, 'nothing after the cancel');
    const r = (await s.call('GET', `/reports/${body.id}`)).body;
    assert.equal(r.status, 'cancelled');
    assert.equal(r.sections_done, 1);
    assert.equal((await s.call('POST', `/reports/${body.id}/cancel`)).status, 400);
    assert.equal((await s.call('DELETE', `/reports/${body.id}`)).status, 204);
    assert.equal((await s.call('GET', `/reports/${body.id}`)).status, 404);
  } finally {
    s.close();
  }
});

test('a report left running by a stopped server resumes at the next unfinished section', async () => {
  const writer = fakeWriter();
  const s = await startApp(writer);
  try {
    const sections = sectionsFor('2025-26').map((x, i) => (i < 3 ? { ...x, done: true, markdown: `Saved ${x.key}.`, evidence_ids: ['e_old'] } : { ...x, done: false }));
    const id = Number(s.db.prepare(`INSERT INTO reports (tax_year, status, stage, sections_json, created_at, started_at)
      VALUES ('2025-26', 'running', 'spending: writing', ?, ?, ?)`).run(JSON.stringify(sections), '2026-12-14T00:00:00Z', '2026-12-14T00:00:00Z').lastInsertRowid);
    await s.reports.service.resume();
    const r = (await s.call('GET', `/reports/${id}`)).body;
    assert.equal(r.status, 'done');
    assert.deepEqual(writer.calls.map((c) => c.key), ['subscriptions', 'anomalies', 'review'], 'done sections are not redone');
    assert.match(r.report_md, /Saved overview\./);
  } finally {
    s.close();
  }
});

test('a writer failure fails the report; a bad year is refused', async () => {
  const s = await startApp(fakeWriter({ failOn: 'income' }));
  try {
    assert.equal((await s.call('POST', '/reports', { tax_year: '2025' })).status, 400);
    const { body } = await s.call('POST', '/reports', { tax_year: '2025-26' });
    await s.reports.service.idle();
    const r = (await s.call('GET', `/reports/${body.id}`)).body;
    assert.equal(r.status, 'failed');
    assert.match(r.error, /HTTP 500/);
    assert.equal(r.sections_done, 2);
  } finally {
    s.close();
  }
});
