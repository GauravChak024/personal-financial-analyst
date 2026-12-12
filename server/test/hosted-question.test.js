// The privacy rule for every model call (providers/targets.js), and "ask the hosted model".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { createProvidersRepo, seedDefaults } from '../src/providers/repo.js';
import { modelFor, modelOrReason } from '../src/providers/targets.js';
import { memorySecrets } from '../src/secrets.js';
import { chatDb, fakeAgent } from './chat-fixtures.js';

const CLOUD = { name: 'Cloud', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'big', api_key: 'sk-test-0000' };

test('an aggregates-only provider is refused for anything that sends rows; jobs get the reason instead', () => {
  const providers = createProvidersRepo(openDb(':memory:'), memorySecrets());
  seedDefaults(providers, loadConfig());
  assert.equal(modelFor(providers, 'chat', { rows: true, maxTimeoutMs: 5000 }).llm.timeout_ms, 5000);
  assert.throws(() => modelFor(providers, 'escalation'), /no model is mapped to the escalation role/);
  providers.setRole('chat', providers.create(CLOUD).id, '');
  assert.deepEqual([modelFor(providers, 'chat').rowsAllowed, modelFor(providers, 'chat').dataLeavesLaptop, modelFor(providers, 'chat').llm.model], [false, true, 'big']);
  assert.throws(() => modelFor(providers, 'chat', { rows: true }), /aggregates only/);
  assert.match(modelOrReason(providers, 'chat', { rows: true }).skipped, /aggregates only/);
});

test('a hosted question: its own conversation, the hosted model, nothing personal sent along', async () => {
  const cfg = structuredClone(loadConfig());
  const agent = fakeAgent();
  const server = await new Promise((res) => { const s = createApp({ db: chatDb().db, secrets: memorySecrets(), cfg, worker: agent }).listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  const base = `http://127.0.0.1:${cfg.app.port}/api`;
  const send = (method, path, body) => fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ask = async (body) => (await (await send('POST', '/chat', body)).text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  const status = async () => (await fetch(`${base}/chat/status`)).json();
  try {
    assert.equal((await status()).hosted, null);
    assert.equal((await send('POST', '/chat', { message: 'hi', hosted: true })).status, 400, 'not set up yet');
    await send('POST', '/memory', { key: 'city', fact: 'Lives in Pune' });
    const provider = await (await send('POST', '/settings/providers', CLOUD)).json();
    await send('PUT', '/settings/roles/escalation', { provider_id: provider.id, model: 'big' });
    assert.deepEqual((await status()).hosted, { name: 'Cloud', model: 'big', privacy_mode: 'aggregates' });

    const local = await ask({ message: 'How much did I spend on food delivery?' });
    assert.equal(agent.calls.at(-1).memory.length, 1);
    agent.mode = 'search';   // the agent tries a tool that returns single transactions
    const hosted = await ask({ message: 'How much did I spend on food delivery?', hosted: true, conversation_id: local[0].id });
    const sent = agent.calls.at(-1);
    assert.deepEqual([sent.llm.base_url, sent.llm.model, sent.memory, sent.unseen], ['https://api.example.com/v1', 'big', [], []]);
    assert.notEqual(hosted[0].id, local[0].id);
    assert.match(hosted.find((e) => e.type === 'tool_result').summary, /limited to aggregates/);
    const { messages } = await (await fetch(`${base}/conversations/${hosted[0].id}/messages`)).json();
    assert.equal(messages.at(-1).data_left_laptop, true);
  } finally {
    server.close();
  }
});
