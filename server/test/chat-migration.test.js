// Migration 005 (conversations, messages + FTS5, evidence, traces) and the agent's views.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatDb, EXPECT } from './chat-fixtures.js';

const NOW = '2026-04-01T00:00:00.000Z';

test('v_monthly_category: every month present (zero-filled), transfers left out', () => {
  const { db } = chatDb();
  const months = db.prepare('SELECT DISTINCT month FROM v_monthly_category ORDER BY month').all().map((r) => r.month);
  assert.deepEqual(months, EXPECT.months);
  const perMonth = db.prepare('SELECT COUNT(*) AS n FROM v_monthly_category GROUP BY month').all().map((r) => r.n);
  assert.ok(perMonth.every((n) => n === perMonth[0]), 'same categories every month');
  const food = db.prepare(`SELECT month, out_paise, count FROM v_monthly_category WHERE category = 'Food delivery' ORDER BY month`).all();
  assert.deepEqual(food.map((r) => [r.month, r.out_paise, r.count]), [['2026-01', 77050, 2], ['2026-02', 0, 0], ['2026-03', 61000, 1]]);
  assert.equal(db.prepare('SELECT SUM(out_paise) AS s FROM v_monthly_category').get().s, EXPECT.spendOutAll);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM v_monthly_category WHERE category = 'Credit card bill'`).get().n, 0);
  assert.equal(db.prepare(`SELECT out_paise FROM v_monthly_category WHERE category = 'Uncategorised' AND month = '2026-03'`).get().out_paise, 10000);
});

test('v_merchants and v_accounts', () => {
  const { db } = chatDb();
  const swiggy = db.prepare(`SELECT * FROM v_merchants WHERE counterparty = 'SWIGGY'`).get();
  assert.deepEqual([swiggy.count, swiggy.out_paise, swiggy.first_date, swiggy.last_date], [2, 106000, '2026-01-10', '2026-03-03']);
  const acc = db.prepare('SELECT * FROM v_accounts ORDER BY id').all();
  assert.deepEqual(acc.map((a) => [a.nickname, a.transaction_count, a.balance_paise]), [['Salary account', 7, EXPECT.savBalance], ['Card', 3, null]]);
});

test('messages are searchable with FTS5 and stay in sync on update and delete', () => {
  const { db } = chatDb();
  db.prepare(`INSERT INTO conversations (id, created_at, updated_at) VALUES ('c_1', ?, ?)`).run(NOW, NOW);
  const ins = db.prepare(`INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, 'c_1', ?, ?, ?)`);
  ins.run('m_1', 'user', 'How much on Swiggy last quarter?', NOW);
  ins.run('m_2', 'assistant', '', NOW);
  const hits = (q) => db.prepare(`SELECT m.id FROM messages_fts f JOIN messages m ON m.seq = f.rowid WHERE messages_fts MATCH ?`).all(q).map((r) => r.id);
  assert.deepEqual(hits('swiggy'), ['m_1']);
  db.prepare(`UPDATE messages SET content = 'You spent ₹1,060.00 on Swiggy' WHERE id = 'm_2'`).run();
  assert.deepEqual(hits('swiggy').sort(), ['m_1', 'm_2']);
  db.prepare(`DELETE FROM conversations WHERE id = 'c_1'`).run();   // cascades to messages and the index
  assert.deepEqual(hits('swiggy'), []);
});

test('deleting a conversation removes its evidence but keeps traces (unlinked)', () => {
  const { db } = chatDb();
  db.prepare(`INSERT INTO conversations (id, created_at, updated_at) VALUES ('c_2', ?, ?)`).run(NOW, NOW);
  db.prepare(`INSERT INTO messages (id, conversation_id, role, created_at) VALUES ('m_9', 'c_2', 'assistant', ?)`).run(NOW);
  db.prepare(`INSERT INTO evidence (id, conversation_id, message_id, tool, args_json, result_json, created_at)
    VALUES ('e_1', 'c_2', 'm_9', 'spend_summary', '{}', '{}', ?)`).run(NOW);
  db.prepare(`INSERT INTO traces (conversation_id, message_id, model, created_at) VALUES ('c_2', 'm_9', 'llm', ?)`).run(NOW);
  db.prepare(`DELETE FROM conversations WHERE id = 'c_2'`).run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evidence').get().n, 0);
  const t = db.prepare('SELECT conversation_id, message_id, model FROM traces').get();
  assert.deepEqual([t.conversation_id, t.message_id, t.model], [null, null, 'llm']);
});
