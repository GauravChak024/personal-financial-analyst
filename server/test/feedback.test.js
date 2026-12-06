// The feedback flywheel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { checkCase, createCaseFile, personalBits } from '../src/feedback/cases.js';
import { chatDb, fakeAgent } from './chat-fixtures.js';

const tempCases = () => join(mkdtempSync(join(tmpdir(), 'pfa-fb-')), 'feedback_cases.jsonl');
const good = { question: 'How much did I spend on food delivery in March 2026?', skill: 'spending-questions',
  names: ['Swiggy'], absent: ['transfer'], note: 'card bill payments were counted as spend', synthetic_safe: true };

async function startApp() {
  const cfg = structuredClone(loadConfig());
  cfg.feedback = { casesFile: tempCases() };
  const { db } = chatDb();
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: fakeAgent() });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  const base = `http://127.0.0.1:${cfg.app.port}/api`;
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const ask = async (message) => {
    const r = await fetch(`${base}/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) });
    const events = (await r.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    return { conversationId: events[0].id, messageId: events[1].message_id, userMessageId: events[1].user_message_id };
  };
  return { cfg, db, call, ask, close: () => server.close() };
}

test('personal-looking text is refused; years, merchants and months are fine', () => {
  assert.deepEqual(personalBits('How much on Swiggy in March 2026 (FY 2025-26)?'), []);
  assert.deepEqual(personalBits('I paid ₹2,500 to rahul@okaxis'), ['an amount', 'a UPI handle', 'a number with 4 or more digits']);
  assert.deepEqual(personalBits('PAN ABCDE1234F, IFSC HDFC0001234, call 9876543210'), ['a PAN', 'an account or card number', 'a phone number', 'an IFSC code', 'a number with 4 or more digits']);
  assert.deepEqual(personalBits('mail me at a.b@example.com'), ['an email address']);
  assert.ok(checkCase(good));
  assert.throws(() => checkCase({ ...good, synthetic_safe: false }), /synthetic_safe/);
  assert.throws(() => checkCase({ ...good, note: 'should be Rs 4,120' }), /looks like your own data \(an amount/);
  assert.throws(() => checkCase({ ...good, names: [], absent: [] }), /say what a good answer does/);
  assert.throws(() => checkCase({ ...good, skill: 'Not A Skill' }), /skill/);
});

test('the case file numbers cases fb01, fb02, … and keeps what is already there', () => {
  const path = tempCases();
  const file = createCaseFile(path);
  assert.deepEqual(file.ids(), []);
  assert.equal(file.append({ question: 'a' }).id, 'fb01');
  assert.equal(file.append({ question: 'b' }).id, 'fb02');
  assert.deepEqual(createCaseFile(path).ids(), ['fb01', 'fb02']);
  assert.equal(readFileSync(path, 'utf8').trim().split('\n').length, 2);
});

test('rate an answer: up, down (→ candidate, with a correction), back up (candidate cleared), removed', async () => {
  const s = await startApp();
  try {
    const { conversationId, messageId, userMessageId } = await s.ask('How much did I spend on food delivery?');
    const stored = s.db.prepare('SELECT skill_version, prompts_version FROM messages WHERE id = ?').get(messageId);
    assert.deepEqual({ ...stored }, { skill_version: 'a1b2c3d4e5', prompts_version: 'f6a7b8c9d0' }, 'the versions that answered');

    let r = await s.call('PUT', `/feedback/${messageId}`, { rating: 'up' });
    assert.equal(r.status, 200);
    assert.equal(r.body.case_status, 'none');
    r = await s.call('PUT', `/feedback/${messageId}`, { rating: 'down', correction: '  counted the card bill  ' });
    assert.equal(r.body.case_status, 'candidate');
    assert.equal(r.body.correction, 'counted the card bill');

    const [row] = (await s.call('GET', `/feedback?status=candidate`)).body;
    assert.equal(row.message_id, messageId);
    assert.equal(row.question, 'How much did I spend on food delivery?');
    assert.match(row.answer, /food delivery/);
    assert.equal(row.skill_version, 'a1b2c3d4e5');
    assert.equal((await s.call('GET', `/feedback?conversation_id=${conversationId}`)).body.length, 1);

    r = await s.call('PUT', `/feedback/${messageId}`, { rating: 'up' });
    assert.equal(r.body.case_status, 'none', 'a thumbs-up clears the candidate');
    assert.equal(r.body.correction, 'counted the card bill', 'the correction stays unless replaced');
    r = await s.call('PUT', `/feedback/${messageId}`, { rating: null });
    assert.equal(r.body.rating, null);
    assert.deepEqual((await s.call('GET', '/feedback')).body, []);

    assert.equal((await s.call('PUT', `/feedback/${userMessageId}`, { rating: 'up' })).status, 404, 'only answers can be rated');
    assert.equal((await s.call('PUT', '/feedback/m_nope', { rating: 'up' })).status, 404);
    assert.equal((await s.call('PUT', `/feedback/${messageId}`, { rating: 'meh' })).status, 400);
    assert.equal((await s.call('PUT', `/feedback/${messageId}`, { rating: 'down', correction: 'x'.repeat(1001) })).status, 400);
    assert.equal((await s.call('GET', '/feedback?status=odd')).status, 400);
  } finally {
    s.close();
  }
});

test('a disliked answer becomes a synthetic-safe eval case in the file; the real question never goes there', async () => {
  const s = await startApp();
  try {
    const { messageId } = await s.ask('How much did I spend on food delivery? I paid ₹2,500 to rahul@okaxis');
    assert.equal((await s.call('POST', `/feedback/${messageId}/case`, good)).status, 404, 'not rated yet');
    await s.call('PUT', `/feedback/${messageId}`, { rating: 'down', correction: 'wrong total' });

    let r = await s.call('POST', `/feedback/${messageId}/case`, { ...good, question: 'How much did I pay rahul@okaxis?' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /UPI handle/);
    assert.equal(existsSync(s.cfg.feedback.casesFile), false, 'nothing written on a refusal');

    r = await s.call('POST', `/feedback/${messageId}/case`, good);
    assert.equal(r.status, 201);
    assert.equal(r.body.case.id, 'fb01');
    assert.equal(r.body.feedback.case_status, 'accepted');
    assert.equal(r.body.feedback.case_id, 'fb01');
    const lines = readFileSync(s.cfg.feedback.casesFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0].from, { skill: 'spending-questions', skill_version: 'a1b2c3d4e5', prompts_version: 'f6a7b8c9d0',
      rated_on: lines[0].from.rated_on });
    assert.equal(lines[0].question, good.question);
    assert.doesNotMatch(JSON.stringify(lines[0]), /rahul|2,500|wrong total/, 'the real question and correction stay in app.db');

    assert.equal((await s.call('POST', `/feedback/${messageId}/case`, good)).status, 400, 'a case only once');
    assert.equal((await s.call('PUT', `/feedback/${messageId}`, { rating: null })).status, 400, 'an accepted case keeps its rating');
    assert.equal((await s.call('PUT', `/feedback/${messageId}`, { rating: 'up' })).body.case_status, 'accepted');

    const second = await s.ask('Show my subscriptions');
    await s.call('PUT', `/feedback/${second.messageId}`, { rating: 'down' });
    r = await s.call('POST', `/feedback/${second.messageId}/reject`);
    assert.equal(r.body.case_status, 'rejected');
    assert.equal((await s.call('POST', `/feedback/${second.messageId}/reject`)).status, 400);
    assert.equal((await s.call('PUT', `/feedback/${second.messageId}`, { rating: 'down' })).body.case_status, 'rejected', 'a decision sticks');
    assert.deepEqual((await s.call('GET', '/feedback?status=candidate')).body, []);
  } finally {
    s.close();
  }
});
