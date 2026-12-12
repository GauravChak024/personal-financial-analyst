// POST /api/chat (SSE relay of the agent's events), conversations (CRUD, FTS search), evidence, traces.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createProvidersRepo } from '../src/providers/repo.js';
import { chatDb, fakeAgent } from './chat-fixtures.js';

let server, base, db, agent, secrets;

before(async () => {
  const cfg = structuredClone(loadConfig());
  ({ db } = chatDb());
  agent = fakeAgent();
  secrets = memorySecrets();
  const app = createApp({ db, secrets, cfg, worker: agent });
  server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
});
after(() => server?.close());

const api = async (path, { method = 'GET', body } = {}) => {
  const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};

/** POST /api/chat and collect the SSE events; onEvent sees each one; aborting `controller` = the browser leaving. */
async function ask(body, { onEvent, controller } = {}) {
  const ac = controller ?? new AbortController();
  const r = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
  if (!r.headers.get('content-type')?.startsWith('text/event-stream')) return { status: r.status, error: (await r.json()).error, events: [] };
  const events = [];
  const dec = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          const ev = JSON.parse(line.slice(6));
          events.push(ev);
          onEvent?.(ev);
        }
      }
    }
  } catch (e) {
    if (!ac.signal.aborted) throw e;
  }
  return { status: r.status, events };
}
const ofType = (events, type) => events.filter((e) => e.type === type);
async function until(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (await fn()) return;
  assert.fail('timed out waiting');
}

test('a question: events relayed in order; question, answer, tool call, evidence and trace stored', async () => {
  agent.mode = 'ok';
  const { status, events } = await ask({ message: 'How much did I spend on food delivery?' });
  assert.equal(status, 200);
  assert.deepEqual(events.map((e) => e.type),
    ['conversation', 'message', 'status', 'route', 'tool_call', 'tool_result', 'token', 'token', 'trace', 'final']);
  const conv = events[0];
  assert.match(conv.id, /^c_/);
  assert.equal(conv.title, 'How much did I spend on food delivery?');
  const { message_id: mid, user_message_id: uid } = events[1];
  assert.equal(ofType(events, 'final')[0].answer, 'You spent ₹1,380.50 on food delivery.');

  const sent = agent.calls.at(-1);   // what Node sent the agent: only the new message, plus how to reach the tools
  assert.deepEqual([sent.conversation_id, sent.message_id, sent.message, sent.thinking], [conv.id, mid, 'How much did I spend on food delivery?', null]);
  assert.equal(sent.mcp.url, `${base}/mcp`);
  assert.deepEqual(sent.mcp.headers, { 'x-pfa-conversation': conv.id, 'x-pfa-message': mid });
  assert.deepEqual(sent.budget, { tool_calls: 6, seconds: 60 });
  assert.equal(sent.llm.model, 'llm');
  assert.match(sent.today, /^\d{4}-\d{2}-\d{2}$/);

  const { body } = await api(`/api/conversations/${conv.id}/messages`);
  const [q, a] = body.messages;
  assert.deepEqual([q.id, q.role, q.content], [uid, 'user', 'How much did I spend on food delivery?']);
  assert.deepEqual([a.id, a.role, a.status, a.content, a.skill, a.model, a.thinking, a.data_left_laptop],
    [mid, 'assistant', 'done', 'You spent ₹1,380.50 on food delivery.', 'spending-questions', 'llm', false, false]);
  const evId = ofType(events, 'tool_result')[0].evidence_id;
  assert.deepEqual(a.tool_calls, [{ id: 't1', name: 'spend_summary', args: { categories: ['Food delivery'] }, evidence_id: evId, summary: 'total ₹1,380.50' }]);
  assert.deepEqual(a.evidence_ids, [evId]);

  const ev = await api(`/api/evidence/${evId}`);
  assert.deepEqual([ev.body.tool, ev.body.message_id, ev.body.conversation_id, ev.body.result.total_paise], ['spend_summary', mid, conv.id, 138050]);
  assert.equal((await api('/api/evidence/e_nope')).status, 404);

  const trace = db.prepare('SELECT * FROM traces WHERE message_id = ?').get(mid);
  assert.deepEqual([trace.provider, trace.model, trace.prompt_tokens, trace.completion_tokens, trace.ttft_ms, trace.cache_tokens],
    ['Local LLM (llama.cpp)', 'llm', 1820, 96, 140, 1500]);

  const { body: steps } = await api(`/api/messages/${mid}/trace`);
  assert.deepEqual([steps.model_calls, steps.tool_calls, steps.prompt_tokens, steps.cached], [1, 1, 1820, false]);
  assert.deepEqual(steps.steps.map((s) => s.type).sort(), ['model', 'tool']);
  assert.equal(steps.steps.find((s) => s.type === 'tool').evidence_id, evId);
  assert.ok(steps.steps.every((s) => s.start_ms >= 0));
  assert.equal((await api(`/api/messages/${uid}/trace`)).status, 404, 'a question has no steps');
});

test('a follow-up in the same conversation; "ask again with thinking" is passed on', async () => {
  agent.mode = 'ok';
  const first = await ask({ message: 'Food delivery spend?' });
  const cid = first.events[0].id;
  const second = await ask({ conversation_id: cid, message: 'And with thinking?', thinking: true });
  assert.equal(second.events[0].id, cid);
  assert.equal(agent.calls.at(-1).thinking, true);
  assert.equal(agent.calls.at(-1).message, 'And with thinking?');
  const { body } = await api(`/api/conversations/${cid}/messages`);
  assert.equal(body.messages.length, 4);
  assert.deepEqual([body.messages[2].thinking_requested, body.messages[3].thinking], [true, true]);
});

test('bad requests are refused before the stream starts', async () => {
  assert.deepEqual((await ask({ message: '   ' })).status, 400);
  assert.deepEqual((await ask({ message: 'x'.repeat(4001) })).status, 400);
  assert.deepEqual((await ask({ message: 'hi', thinking: 'yes' })).status, 400);
  const unknown = await ask({ conversation_id: 'c_missing', message: 'hi' });
  assert.deepEqual([unknown.status, unknown.error], [404, 'conversation not found']);
});

test('agent errors, an unreachable worker and a stream with no answer end the turn as errors', async () => {
  agent.mode = 'error';
  const e1 = await ask({ message: 'error please' });
  assert.deepEqual(ofType(e1.events, 'error')[0], { type: 'error', code: 'llm_unavailable', message: 'LLM endpoint not reachable' });
  const m1 = (await api(`/api/conversations/${e1.events[0].id}/messages`)).body.messages[1];
  assert.deepEqual([m1.status, m1.error_code, m1.tool_calls.length], ['error', 'llm_unavailable', 1]);

  agent.mode = 'unreachable';
  const e2 = await ask({ message: 'worker down' });
  assert.equal(ofType(e2.events, 'error')[0].code, 'worker_unavailable');
  const m2 = (await api(`/api/conversations/${e2.events[0].id}/messages`)).body.messages[1];
  assert.deepEqual([m2.status, m2.error_code], ['error', 'worker_unavailable']);

  agent.mode = 'incomplete';
  const e3 = await ask({ message: 'no final' });
  assert.equal(ofType(e3.events, 'error')[0].code, 'incomplete');
  const m3 = (await api(`/api/conversations/${e3.events[0].id}/messages`)).body.messages[1];
  assert.deepEqual([m3.status, m3.content], ['error', 'You spent ₹1,380.50.']);
});

test('the browser leaving aborts the agent; the partial answer is kept as aborted; the turn held the LLM gate', async () => {
  agent.mode = 'hang';
  agent.aborted = false;
  let cid, gotToken = false;
  const controller = new AbortController();
  const run = ask({ message: 'slow one' }, { controller, onEvent: (ev) => {
    if (ev.type === 'conversation') cid = ev.id;
    if (ev.type === 'token') gotToken = true;
  } });
  await until(() => gotToken);
  const status = (await api('/api/chat/status')).body;
  assert.deepEqual([status.running.length, status.gate.chats_running], [1, 1]);
  controller.abort();
  await run;
  await until(() => agent.aborted);
  await until(async () => (await api(`/api/conversations/${cid}/messages`)).body.messages[1].status === 'aborted');
  const m = (await api(`/api/conversations/${cid}/messages`)).body.messages[1];
  assert.equal(m.content, 'You spent ');
  assert.equal((await api('/api/chat/status')).body.gate.chats_running, 0);
});

test('a chat model limited to aggregates: no row-level tools for that turn, and data left the laptop', async () => {
  const providers = createProvidersRepo(db, secrets);
  const local = providers.roles().find((r) => r.role === 'chat');
  const cloud = providers.create({ name: 'Cloud test', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'm',
    privacy_mode: 'aggregates' });
  providers.setRole('chat', cloud.id, 'm');
  try {
    agent.mode = 'search';
    const { events } = await ask({ message: 'list my swiggy orders' });
    assert.match(ofType(events, 'tool_result')[0].summary, /aggregates/);
    const mid = events[1].message_id;
    const m = (await api(`/api/conversations/${events[0].id}/messages`)).body.messages[1];
    assert.equal(m.data_left_laptop, true);
    const trace = db.prepare('SELECT provider FROM traces WHERE message_id = ?').get(mid);
    assert.equal(trace.provider, 'Cloud test');
  } finally {
    providers.setRole('chat', local.provider_id, local.model);
  }
});

test('conversations: list, search (FTS + title), rename, pin, delete with evidence; traces stay', async () => {
  agent.mode = 'ok';
  const a = await ask({ message: 'Netflix charges this year?' });
  const cid = a.events[0].id, mid = a.events[1].message_id;
  const evId = ofType(a.events, 'tool_result')[0].evidence_id;
  assert.ok((await api('/api/conversations?q=netflix')).body.some((c) => c.id === cid), 'question words');
  assert.ok((await api('/api/conversations?q=1,380')).body.some((c) => c.id === cid), 'answer words');
  assert.ok(!(await api('/api/conversations?q=zebra')).body.some((c) => c.id === cid));
  assert.ok((await api('/api/conversations?q=%22')).status === 200, 'punctuation only: no FTS syntax error');

  const renamed = await api(`/api/conversations/${cid}`, { method: 'PATCH', body: { title: 'Streaming costs', pinned: true } });
  assert.deepEqual([renamed.body.title, renamed.body.title_source, renamed.body.pinned], ['Streaming costs', 'user', true]);
  assert.equal((await api('/api/conversations')).body[0].id, cid, 'pinned first');
  assert.ok((await api('/api/conversations?q=streaming')).body.some((c) => c.id === cid), 'title search');
  assert.equal((await api(`/api/conversations/${cid}`, { method: 'PATCH', body: { pinned: 'yes' } })).status, 400);
  const created = await api('/api/conversations', { method: 'POST', body: {} });
  assert.deepEqual([created.status, created.body.title], [201, 'New conversation']);

  assert.equal((await api(`/api/conversations/${cid}`, { method: 'DELETE' })).status, 204);
  assert.equal((await api(`/api/conversations/${cid}/messages`)).status, 404);
  assert.equal((await api(`/api/evidence/${evId}`)).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM traces WHERE message_id IS NULL AND conversation_id IS NULL').get().n >= 1, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM traces WHERE message_id = ?').get(mid).n, 0);
  assert.equal((await api(`/api/conversations/${cid}`, { method: 'DELETE' })).status, 404);
});
