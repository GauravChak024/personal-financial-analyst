// SQL for memory facts. Saving a fact replaces the earlier one on the same topic.
import { ValidationError } from '../lib/errors.js';
import { tx } from '../db/index.js';
import { capForChat, checkFact, SOURCES } from './facts.js';

const now = () => new Date().toISOString();
const STATUSES = ['proposed', 'confirmed', 'dismissed'];

export function createMemoryRepo(db) {
  const get = (id) => db.prepare('SELECT * FROM memory_facts WHERE id = ?').get(id) ?? null;

  /** Make `id` the confirmed fact for its key (inside a transaction). → the ids it replaced. */
  function promote(row, t) {
    const replaced = row.key === 'other' ? [] : db.prepare(`SELECT id FROM memory_facts WHERE key = ? AND status = 'confirmed' AND id <> ?`)
      .all(row.key, row.id).map((r) => r.id);
    for (const old of replaced) db.prepare(`UPDATE memory_facts SET status = 'dismissed', updated_at = ? WHERE id = ?`).run(t, old);
    db.prepare(`UPDATE memory_facts SET status = 'confirmed', confirmed_at = ?, updated_at = ? WHERE id = ?`).run(t, t, row.id);
    return replaced;
  }

  function insert({ key, fact, source, status, conversationId = null, messageId = null }) {
    const t = now();
    const id = Number(db.prepare(`INSERT INTO memory_facts (key, fact, source, status, conversation_id, message_id, created_at,
      updated_at) VALUES (?,?,?,?,?,?,?,?)`).run(key, fact, source, status, conversationId, messageId, t, t).lastInsertRowid);
    return get(id);
  }

  return {
    get,
    /** status: proposed | confirmed | dismissed (or all); conversationId narrows proposals to one conversation. */
    list({ status = null, conversationId = null } = {}) {
      if (status !== null && !STATUSES.includes(status)) throw new ValidationError(`status: one of ${STATUSES.join(', ')}`);
      const where = [], args = [];
      if (status) { where.push('status = ?'); args.push(status); }
      if (conversationId) { where.push('conversation_id = ?'); args.push(conversationId); }
      return db.prepare(`SELECT * FROM memory_facts ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY updated_at DESC, id DESC`).all(...args);
    },
    /** A fact the chat suggests: stored as proposed, used nowhere until confirmed. */
    propose({ key, fact, source = 'stated', conversationId = null, messageId = null }) {
      if (!SOURCES.includes(source)) throw new ValidationError(`source: one of ${SOURCES.join(', ')}`);
      return insert({ ...checkFact({ key, fact }), source, status: 'proposed', conversationId, messageId });
    },
    /** The user's Save. → { fact, replaced: [ids] }. */
    confirm(id) {
      const row = get(id);
      if (!row) return null;
      if (row.status !== 'proposed') throw new ValidationError(`only a proposed fact can be confirmed (this one is ${row.status})`);
      const replaced = tx(db, () => promote(row, now()));
      return { fact: get(id), replaced };
    },
    /** The user's "Not now". */
    dismiss(id) {
      const row = get(id);
      if (!row) return null;
      if (row.status !== 'proposed') throw new ValidationError(`only a proposed fact can be dismissed (this one is ${row.status})`);
      db.prepare(`UPDATE memory_facts SET status = 'dismissed', updated_at = ? WHERE id = ?`).run(now(), id);
      return get(id);
    },
    /** Added by hand in Settings: the user typed it, so it is confirmed at once. → { fact, replaced }. */
    add({ key, fact }) {
      const checked = checkFact({ key, fact });
      return tx(db, () => {
        const row = insert({ ...checked, source: 'stated', status: 'proposed' });
        const replaced = promote(row, now());
        return { fact: get(row.id), replaced };
      });
    },
    /** New text for a confirmed fact (Settings). */
    edit(id, { fact }) {
      const row = get(id);
      if (!row) return null;
      if (row.status !== 'confirmed') throw new ValidationError('only a saved fact can be edited');
      const checked = checkFact({ key: row.key, fact });
      db.prepare('UPDATE memory_facts SET fact = ?, updated_at = ? WHERE id = ?').run(checked.fact, now(), id);
      return get(id);
    },
    /** Delete a fact (the user's action in Settings). */
    remove: (id) => db.prepare('DELETE FROM memory_facts WHERE id = ?').run(id).changes > 0,
    /** What every chat request carries: the confirmed facts, newest first, capped (facts.js). */
    forChat: () => capForChat(db.prepare(`SELECT key, fact FROM memory_facts WHERE status = 'confirmed'
      ORDER BY updated_at DESC, id DESC`).all()),
  };
}
