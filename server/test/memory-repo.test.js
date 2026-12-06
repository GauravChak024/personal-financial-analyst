// Migration 010 and the memory repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { capForChat, checkFact, sameFact } from '../src/memory/facts.js';
import { createMemoryRepo } from '../src/memory/repo.js';

const setup = () => createMemoryRepo(openDb(':memory:'));

test('a proposal is used nowhere until it is confirmed; "Not now" dismisses it', () => {
  const repo = setup();
  const p = repo.propose({ key: 'salary_account', fact: '  HDFC is my   salary account ' });
  assert.equal(p.status, 'proposed');
  assert.equal(p.fact, 'HDFC is my salary account');
  assert.deepEqual(repo.forChat(), []);
  const { fact, replaced } = repo.confirm(p.id);
  assert.equal(fact.status, 'confirmed');
  assert.ok(fact.confirmed_at);
  assert.deepEqual(replaced, []);
  assert.deepEqual(repo.forChat(), [{ key: 'salary_account', fact: 'HDFC is my salary account' }]);

  const q = repo.propose({ key: 'city', fact: 'Lives in Pune' });
  assert.equal(repo.dismiss(q.id).status, 'dismissed');
  assert.throws(() => repo.confirm(q.id), /only a proposed fact/);
  assert.equal(repo.confirm(9999), null);
  assert.equal(repo.forChat().length, 1);
});

test('confirming a new fact on the same key replaces the old one, which stays as dismissed history', () => {
  const repo = setup();
  const old = repo.confirm(repo.propose({ key: 'tax_regime', fact: 'Uses the old tax regime' }).id).fact;
  const next = repo.propose({ key: 'tax_regime', fact: 'Uses the new tax regime' });
  const { replaced } = repo.confirm(next.id);
  assert.deepEqual(replaced, [old.id]);
  assert.equal(repo.get(old.id).status, 'dismissed');
  assert.deepEqual(repo.list({ status: 'confirmed' }).map((f) => f.fact), ['Uses the new tax regime']);
  // `other` holds unrelated facts: several may be confirmed at once.
  repo.add({ key: 'other', fact: 'Prefers answers in short lists' });
  repo.add({ key: 'other', fact: 'Shares the card with a spouse' });
  assert.equal(repo.list({ status: 'confirmed' }).length, 3);
});

test('add by hand (confirmed at once, source stated), edit, delete; the database refuses two confirmed facts per key', () => {
  const db = openDb(':memory:');
  const repo = createMemoryRepo(db);
  const { fact } = repo.add({ key: 'monthly_rent', fact: 'Pays rent of ₹25,000 a month' });
  assert.equal(fact.source, 'stated');
  assert.equal(fact.status, 'confirmed');
  assert.equal(repo.edit(fact.id, { fact: 'Pays rent of ₹27,000 a month' }).fact, 'Pays rent of ₹27,000 a month');
  const p = repo.propose({ key: 'city', fact: 'Lives in Pune' });
  assert.throws(() => repo.edit(p.id, { fact: 'x' }), /only a saved fact/);
  assert.equal(repo.edit(9999, { fact: 'x' }), null);
  assert.throws(() => db.prepare(`INSERT INTO memory_facts (key, fact, source, status, created_at, updated_at)
    VALUES ('monthly_rent', 'dup', 'stated', 'confirmed', 'now', 'now')`).run(), /UNIQUE/);
  assert.equal(repo.remove(fact.id), true);
  assert.equal(repo.remove(fact.id), false);
  assert.deepEqual(repo.forChat(), []);
});

test('validation: keys from the list, text 1–160 characters, sources stated|learned, statuses', () => {
  const repo = setup();
  assert.throws(() => repo.propose({ key: 'favourite_colour', fact: 'Blue' }), /key: one of/);
  assert.throws(() => repo.propose({ key: 'city', fact: '   ' }), /write the fact/);
  assert.throws(() => repo.propose({ key: 'city', fact: 'x'.repeat(161) }), /at most 160/);
  assert.throws(() => repo.propose({ key: 'city', fact: 'Pune', source: 'guessed' }), /source/);
  assert.throws(() => repo.list({ status: 'deleted' }), /status/);
  assert.deepEqual(checkFact({ key: 'city', fact: 'Lives\nin  Pune' }), { key: 'city', fact: 'Lives in Pune' });
  assert.ok(sameFact('HDFC is my salary account.', ' hdfc is my  salary account'));
});

test('proposals list per conversation; facts outlive the conversation they came from', () => {
  const db = openDb(':memory:');
  const repo = createMemoryRepo(db);
  const t = new Date().toISOString();
  db.prepare(`INSERT INTO conversations (id, title, title_source, created_at, updated_at) VALUES ('c_1', 't', 'auto', ?, ?)`).run(t, t);
  db.prepare(`INSERT INTO messages (id, conversation_id, role, content, status, created_at) VALUES ('m_1', 'c_1', 'assistant', '', 'done', ?)`).run(t);
  const p = repo.propose({ key: 'salary_account', fact: 'HDFC is my salary account', conversationId: 'c_1', messageId: 'm_1' });
  repo.propose({ key: 'city', fact: 'Lives in Pune' });
  assert.deepEqual(repo.list({ status: 'proposed', conversationId: 'c_1' }).map((f) => f.id), [p.id]);
  repo.confirm(p.id);
  db.prepare(`DELETE FROM conversations WHERE id = 'c_1'`).run();
  const kept = repo.get(p.id);
  assert.equal(kept.status, 'confirmed');
  assert.equal(kept.conversation_id, null);
  assert.equal(kept.message_id, null);
});

test('capForChat: newest first as given, at most 12 facts and 800 characters', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ key: 'other', fact: `Fact number ${i}` }));
  assert.equal(capForChat(many).length, 12);
  const long = Array.from({ length: 6 }, (_, i) => ({ key: 'other', fact: `${i}`.padEnd(150, 'x') }));
  const capped = capForChat(long);
  assert.equal(capped.length, 5);
  assert.ok(capped.reduce((n, f) => n + f.fact.length, 0) <= 800);
  assert.equal(capped[0].fact[0], '0');
});
