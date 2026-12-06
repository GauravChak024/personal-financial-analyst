// The /api/memory routes and the background proposer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createProvidersRepo, seedDefaults } from '../src/providers/repo.js';
import { createLlmGate } from '../src/chat/llm-gate.js';
import { createMemoryExtractor } from '../src/memory/extractor.js';
import { createMemoryRepo } from '../src/memory/repo.js';
import { openDb } from '../src/db/index.js';
import { chatDb, fakeAgent, workerWith } from './chat-fixtures.js';

/** A fake /memory/extract: records requests, answers with `reply` (an object, or an Error to throw). */
function fakeExtract(reply = { proposals: [{ key: 'salary_account', fact: 'HDFC is my salary account', source: 'stated' }] }) {
  return { calls: [], async extractFacts(body) { this.calls.push(body); if (reply instanceof Error) throw reply; return structuredClone(reply); } };
}

async function startApp({ memoryClient }) {
  const cfg = structuredClone(loadConfig());
  const { db } = chatDb();
  const agent = fakeAgent();
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: workerWith(agent, memoryClient) });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  const base = `http://127.0.0.1:${cfg.app.port}/api`;
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const ask = async (body) => {
    const r = await fetch(`${base}/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await r.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  };
  const until = async (fn) => { for (let i = 0; i < 200 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { agent, call, ask, until, close: () => server.close() };
}

test('chat → background proposal → Save → the next conversation carries the fact; nothing before the Save', async () => {
  const client = fakeExtract();
  const s = await startApp({ memoryClient: client });
  try {
    const events = await s.ask({ message: 'HDFC is my salary account. How much did I spend on food delivery?' });
    const conversationId = events[0].id, messageId = events[1].message_id;
    assert.deepEqual(s.agent.calls[0].memory, [], 'no confirmed facts yet');
    await s.until(async () => (await s.call('GET', `/memory?status=proposed&conversation_id=${conversationId}`)).body.length);
    assert.equal(client.calls[0].message, 'HDFC is my salary account. How much did I spend on food delivery?');
    assert.deepEqual(client.calls[0].existing, []);
    assert.match(client.calls[0].llm.base_url, /:8090\/v1$/);
    assert.ok(client.calls[0].llm.timeout_ms <= 30_000);
    const [p] = (await s.call('GET', `/memory?status=proposed&conversation_id=${conversationId}`)).body;
    assert.equal(p.message_id, messageId, 'shown under the answer');

    await s.ask({ message: 'And in March?' , conversation_id: conversationId });
    assert.deepEqual(s.agent.calls[1].memory, [], 'a proposal is not used before the Save');

    const saved = await s.call('POST', `/memory/${p.id}/confirm`);
    assert.equal(saved.body.fact.status, 'confirmed');
    await s.ask({ message: 'What did I spend on rent?' });
    assert.deepEqual(s.agent.calls[2].memory, [{ key: 'salary_account', fact: 'HDFC is my salary account' }]);
    await s.until(async () => client.calls.length === 3);
    assert.deepEqual(client.calls[2].existing, [{ key: 'salary_account', fact: 'HDFC is my salary account' }]);
    const all = (await s.call('GET', '/memory')).body;
    assert.equal(all.filter((f) => f.fact === 'HDFC is my salary account').length, 1, 'a known fact is not proposed again');
  } finally {
    s.close();
  }
});

test('REST: add by hand, edit, dismiss, delete, status, errors', async () => {
  const s = await startApp({ memoryClient: null });
  try {
    const added = await s.call('POST', '/memory', { key: 'city', fact: 'Lives in Pune' });
    assert.equal(added.status, 201);
    assert.equal(added.body.fact.status, 'confirmed');
    const moved = await s.call('POST', '/memory', { key: 'city', fact: 'Lives in Bengaluru' });
    assert.deepEqual(moved.body.replaced, [added.body.fact.id]);
    assert.equal((await s.call('PATCH', `/memory/${moved.body.fact.id}`, { fact: 'Lives in Bengaluru since 2024' })).body.fact,
      'Lives in Bengaluru since 2024');
    assert.equal((await s.call('POST', '/memory', { key: 'shoe_size', fact: '9' })).status, 400);
    assert.equal((await s.call('PATCH', '/memory/9999', { fact: 'x' })).status, 404);
    assert.equal((await s.call('POST', `/memory/${moved.body.fact.id}/dismiss`)).status, 400, 'only proposals can be dismissed');
    assert.equal((await s.call('POST', '/memory/abc/confirm')).status, 400);
    assert.equal((await s.call('DELETE', `/memory/${moved.body.fact.id}`)).status, 204);
    assert.equal((await s.call('DELETE', `/memory/${moved.body.fact.id}`)).status, 404);
    const st = (await s.call('GET', '/memory/status')).body;
    assert.ok(st.keys.includes('salary_account'));
    assert.equal(st.proposer.enabled, false);
    assert.equal((await s.call('GET', '/memory?status=gone')).status, 400);
  } finally {
    s.close();
  }
});

function setup() {
  const db = openDb(':memory:');
  const providers = createProvidersRepo(db, memorySecrets());
  seedDefaults(providers, loadConfig());
  return { providers, repo: createMemoryRepo(db) };
}
const turn = { conversationId: null, messageId: null, message: 'I am on the new tax regime and I rent in Pune for 25000' };

test('proposer: waits for a running chat; at most 2 proposals; bad keys and too-long facts dropped', async () => {
  const { providers, repo } = setup();
  const gate = createLlmGate();
  const client = fakeExtract({ proposals: [
    { key: 'favourite_colour', fact: 'Blue' },
    { key: 'tax_regime', fact: 'Uses the new tax regime', source: 'stated' },
    { key: 'city', fact: 'x'.repeat(200) },
    { key: 'monthly_rent', fact: 'Pays rent of ₹25,000 a month', source: 'learned' },
    { key: 'other', fact: 'A third good one' },
  ] });
  const ex = createMemoryExtractor({ repo, providers, gate, worker: client });
  let endChat;
  const chat = gate.foreground(() => new Promise((r) => { endChat = r; }));
  ex.afterAnswer(turn);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(client.calls.length, 0, 'extraction waits while a chat runs');
  endChat();
  await chat;
  await ex.idle();
  const proposed = repo.list({ status: 'proposed' });
  assert.deepEqual(proposed.map((f) => [f.key, f.source]).sort(), [['monthly_rent', 'learned'], ['tax_regime', 'stated']],
    'the first two that pass the checks');
  assert.equal(ex.status().last.proposed, 2);
});

test('proposer: an aggregates-only chat provider is never sent the message; worker errors change nothing', async () => {
  const { providers, repo } = setup();
  const broken = createMemoryExtractor({ repo, providers, worker: fakeExtract(new Error('worker down')) });
  broken.afterAnswer(turn);
  await broken.idle();
  assert.equal(broken.status().failed, 1);
  assert.deepEqual(repo.list(), []);

  const cloud = providers.create({ name: 'Cloud', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'm' });
  providers.setRole('chat', cloud.id, 'm');
  const client = fakeExtract();
  const ex = createMemoryExtractor({ repo, providers, worker: client });
  ex.afterAnswer(turn);
  await ex.idle();
  assert.equal(client.calls.length, 0);
  assert.match(ex.status().last.skipped, /aggregates only/);
});
