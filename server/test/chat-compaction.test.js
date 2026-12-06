// Background compaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { chatDb, fakeAgent, workerWith } from './chat-fixtures.js';

function fakeCompact(reply = { compacted: true, reason: '40000 tokens ≥ 39321', tokens: 40000, budget: 39321, turns_folded: 6, gist: 'model (6/6 used)' }) {
  return { calls: [], async compact(body) { this.calls.push(body); if (reply instanceof Error) throw reply; return structuredClone(reply); } };
}

async function startApp(compactionClient) {
  const cfg = structuredClone(loadConfig());
  cfg.feedback = { casesFile: 'unused.jsonl' };
  const { db } = chatDb();
  const agent = fakeAgent();
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: workerWith(agent, compactionClient) });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  const base = `http://127.0.0.1:${cfg.app.port}/api`;
  const ask = async (message) => {
    const r = await fetch(`${base}/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) });
    return (await r.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  };
  const status = async () => (await (await fetch(`${base}/chat/status`)).json()).compaction;
  const until = async (fn) => { for (let i = 0; i < 200 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { agent, ask, status, until, close: () => server.close() };
}

test('a done answer queues /compact with the chat model and the configured fraction', async () => {
  const client = fakeCompact();
  const s = await startApp(client);
  try {
    const events = await s.ask('How much did I spend on food delivery?');
    await s.until(async () => (await s.status()).done === 1);
    assert.equal(client.calls.length, 1);
    const [body] = client.calls;
    assert.equal(body.conversation_id, events[0].id);
    assert.equal(body.fraction, 0.6);
    assert.equal(body.llm.context_length, 65536, 'the local model\'s window: budgets follow the model');
    assert.ok(body.llm.timeout_ms <= 60_000);
    const st = await s.status();
    assert.deepEqual({ enabled: st.enabled, compacted: st.last.compacted, failed: st.failed, folded: st.last.turns_folded },
      { enabled: true, compacted: true, failed: 0, folded: 6 });

    s.agent.mode = 'error';
    await s.ask('And in March?');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(client.calls.length, 1, 'no compaction after a failed turn');
  } finally {
    s.close();
  }
});

test('a /compact failure is counted and logged, never shown; off without a client', async () => {
  const s = await startApp(fakeCompact(new Error('worker down')));
  try {
    const events = await s.ask('How much did I spend on food delivery?');
    assert.equal(events.at(-1).type, 'final');
    await s.until(async () => (await s.status()).failed === 1);
    assert.match((await s.status()).last.error, /worker down/);
  } finally {
    s.close();
  }
  const off = await startApp(null);
  try {
    await off.ask('hi');
    assert.equal((await off.status()).enabled, false);
  } finally {
    off.close();
  }
});
