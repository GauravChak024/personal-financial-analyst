// PFA_DATA_DIR / PFA_PORT overrides, so a second Node instance can serve the synthetic eval database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ROOT, applyEnv, dataDir, loadConfig } from '../src/config.js';

test('no overrides: data/ and the configured port', () => {
  assert.equal(dataDir({}), join(ROOT, 'data'));
  const cfg = applyEnv(structuredClone(loadConfig()), {});
  assert.equal(cfg.app.port, loadConfig().app.port);
  assert.equal(cfg.import?.uploadsDir, undefined);
});

test('PFA_DATA_DIR (relative to the repo) and PFA_PORT; uploads follow the data dir', () => {
  const env = { PFA_DATA_DIR: 'data/synthetic', PFA_PORT: '8710' };
  assert.equal(dataDir(env), join(ROOT, 'data', 'synthetic'));
  const cfg = applyEnv(structuredClone(loadConfig()), env);
  assert.equal(cfg.app.port, 8710);
  assert.equal(cfg.import.uploadsDir, join(ROOT, 'data', 'synthetic', 'uploads'));
  assert.throws(() => applyEnv(structuredClone(loadConfig()), { PFA_PORT: 'abc' }), /not a port/);
});

test('PFA_WORKER_PORT points a second instance at its own worker (its own knowledge index)', () => {
  const cfg = applyEnv(structuredClone(loadConfig()), { PFA_WORKER_PORT: '8721' });
  assert.equal(cfg.aiWorker.port, 8721);
  assert.equal(cfg.aiWorker.host, loadConfig().aiWorker.host);
  assert.throws(() => applyEnv(structuredClone(loadConfig()), { PFA_WORKER_PORT: '0' }), /PFA_WORKER_PORT: not a port/);
});

test('the pages get the same pinned date, for the tax year they open on', async () => {
  const { createApp } = await import('../src/app.js');
  const { memorySecrets } = await import('../src/secrets.js');
  const { chatDb } = await import('./chat-fixtures.js');
  const cfg = applyEnv(structuredClone(loadConfig()), { PFA_TODAY: '2026-03-31' });
  const app = createApp({ db: chatDb().db, secrets: memorySecrets(), cfg, worker: {} });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  const body = await fetch(`http://127.0.0.1:${cfg.app.port}/api/today`).then((r) => r.json());
  server.close();
  assert.deepEqual(body, { today: '2026-03-31' });
});

test('PFA_TODAY pins "today" for an eval instance: the agent request and get_schema agree', async () => {
  const { memorySecrets } = await import('../src/secrets.js');
  const { createApp } = await import('../src/app.js');
  const { chatDb, fakeAgent, callMcpTool } = await import('./chat-fixtures.js');
  assert.throws(() => applyEnv(structuredClone(loadConfig()), { PFA_TODAY: '31-03-2026' }), /PFA_TODAY: not a date/);
  const cfg = applyEnv(structuredClone(loadConfig()), { PFA_TODAY: '2026-03-31' });
  assert.equal(cfg.app.today, '2026-03-31');
  const agent = fakeAgent();
  const app = createApp({ db: chatDb().db, secrets: memorySecrets(), cfg, worker: agent });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  try {
    const r = await fetch(`http://127.0.0.1:${cfg.app.port}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'food delivery?' }) });
    await r.text();
    assert.equal(agent.calls[0].today, '2026-03-31');
    const schema = await callMcpTool(agent.calls[0].mcp, 'get_schema', {});
    assert.equal(schema.today, '2026-03-31');
    assert.equal(schema.financial_year.label, '2025-26');
  } finally {
    server.close();
  }
});
