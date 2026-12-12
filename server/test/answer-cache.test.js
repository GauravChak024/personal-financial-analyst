// The answer cache: a repeated first question is answered without the agent while nothing it depends on has changed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createAnswerCache, normalise } from '../src/chat/answer-cache.js';
import { createChatRepo } from '../src/chat/repo.js';
import { chatDb, fakeAgent } from './chat-fixtures.js';

let server, base, db, agent, cfg;

beforeEach(async () => {
  cfg = structuredClone(loadConfig());
  ({ db } = chatDb());
  agent = fakeAgent();
  server = await new Promise((res) => { const s = createApp({ db, secrets: memorySecrets(), cfg, worker: agent }).listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
});
afterEach(() => server.close());

async function ask(message, extra = {}) {
  const r = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, ...extra }) });
  const events = (await r.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  const of = (type) => events.find((e) => e.type === type);
  return { events, conversation: of('conversation').id, id: of('message').message_id, final: of('final') };
}
const get = async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };
const send = (method, path, body) => fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
const Q = 'How much did I spend on food delivery?';

test('the same question in a new conversation is answered from the store, whole: text, tool calls, own evidence', async () => {
  const first = await ask(Q);
  const again = await ask('  how much did I spend on  food delivery ');
  assert.equal(agent.calls.length, 1, 'the agent was asked once');
  assert.equal(again.final.answer, first.final.answer);
  assert.equal(again.final.cached, true);
  const { body: { messages: [, a] } } = await get(`/api/conversations/${again.conversation}/messages`);
  assert.deepEqual([a.status, a.skill, a.cached_from, a.tool_calls[0].name], ['done', 'spending-questions', first.id, 'spend_summary']);
  assert.notEqual(a.evidence_ids[0], first.final.evidence_ids[0]);
  await send('DELETE', `/api/conversations/${first.conversation}`);
  assert.equal((await get(`/api/evidence/${a.evidence_ids[0]}`)).body.tool, 'spend_summary', 'the copy survives the original');
  await ask(Q);
  assert.equal(agent.calls.length, 2, 'with the original gone, the question is answered live');
});

test('a follow-up after a cached answer reaches the agent with that turn; follow-ups themselves are never cached', async () => {
  await ask(Q);
  const c = await ask(Q);
  await ask('and in March?', { conversation_id: c.conversation });
  const sent = agent.calls.at(-1);
  assert.equal(sent.unseen.length, 1);
  assert.deepEqual([sent.unseen[0].question, sent.unseen[0].tools[0].name], [Q, 'spend_summary']);
  const d = await ask(Q);
  await ask('and in March?', { conversation_id: d.conversation });
  assert.equal(agent.calls.length, 3, 'the follow-up was asked live both times');
  await ask(Q, { conversation_id: d.conversation });
  assert.equal(agent.calls.length, 4, 'and so is a repeat inside a conversation ("work it out again")');
});

test('changed data, memory or thinking choice asks again; a thumbs-down answer is not repeated', async () => {
  const asks = async (n, why, ...args) => { const r = await ask(Q, ...args); assert.equal(agent.calls.length, n, why); return r; };
  await asks(1, 'first');
  db.prepare('UPDATE transactions SET amount_paise = amount_paise - 100 WHERE id = 2').run();
  await asks(2, 'a transaction changed');
  await asks(2, 'unchanged since');
  await asks(3, 'thinking on is another answer', { thinking: true });
  await send('POST', '/api/memory', { key: 'salary_account', fact: 'HDFC is my salary account' });
  await asks(4, 'a new confirmed fact');
  const latest = await asks(4, 'cached again');
  await send('PUT', `/api/feedback/${latest.id}`, { rating: 'down' });
  const rated = (await get('/api/feedback')).body;
  assert.ok(JSON.stringify(rated).includes(latest.id), 'the thumbs-down on the copy was stored');
  await asks(5, 'disliked: not repeated');
});

test('the context changes with the day and the model; a switched-off cache finds nothing', () => {
  const repo = createChatRepo(db);
  const cache = createAnswerCache({ db, repo, evidence: null });
  const turn = { message: Q, thinking: null, today: '2026-03-31', memory: [], target: { llm: { base_url: 'x', model: 'a' }, rowsAllowed: true } };
  const context = cache.context(turn);
  assert.notEqual(cache.context({ ...turn, today: '2026-04-01' }), context);
  assert.notEqual(cache.context({ ...turn, target: { ...turn.target, llm: { base_url: 'x', model: 'b' } } }), context);
  const c = repo.createConversation();
  const m = repo.finishMessage(repo.addMessage({ conversationId: c.id, role: 'assistant' }).id, { status: 'done', content: 'ok' });
  assert.equal(cache.store(turn, context, { ...m, unverified_numbers: ['₹5'] }), false, 'a flagged figure is never repeated');
  assert.equal(cache.store(turn, context, m), true);
  assert.equal(cache.find(turn, context).id, m.id);
  assert.equal(createAnswerCache({ db, repo, evidence: null, enabled: false }).find(turn, context), null);
});

test('a failed answer is not stored', async () => {
  agent.mode = 'error';
  await ask(Q);
  agent.mode = 'ok';
  await ask(Q);
  assert.equal(agent.calls.length, 2);
  const status = (await get('/api/chat/status')).body.cache;
  assert.deepEqual([status.enabled, status.entries, status.hits], [true, 1, 0]);
});

test('every table the tools read bumps the data version; a daily page check does not', () => {
  const version = () => db.prepare('SELECT version FROM data_version').get().version;
  const triggers = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'dv_%'`).all().map((t) => t.name));
  for (const t of ['accounts', 'transactions', 'categories', 'mf_transactions', 'cg_lots', 'holdings', 'tax_docs', 'tax_profile', 'rules_packs', 'documents']) {
    for (const op of 'iud') assert.ok(triggers.has(`dv_${t}_${op}`), `${t} ${op}`);
  }
  db.prepare(`INSERT INTO documents (collection, doc_type, title, mime, size_bytes, content_hash, created_at, updated_at)
    VALUES ('personal','policy','P','text/plain',1,'h','t','t')`).run();
  const before = version();
  db.prepare(`UPDATE documents SET last_checked_at = 'x'`).run();
  assert.equal(version(), before);
  db.prepare(`UPDATE documents SET status = 'ready'`).run();
  assert.equal(version(), before + 1);
});

test('normalise: case, spacing and closing punctuation only', () => {
  assert.equal(normalise('  How  much? '), 'how much');
  assert.notEqual(normalise('spend in 2025'), normalise('spend in 2026'));
});
