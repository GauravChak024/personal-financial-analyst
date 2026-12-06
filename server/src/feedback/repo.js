// SQL for ratings. A thumbs-down becomes a candidate that a person rewrites as an eval case or rejects.
import { ValidationError } from '../lib/errors.js';
import { checkCase } from './cases.js';

const now = () => new Date().toISOString();
const STATUSES = ['none', 'candidate', 'accepted', 'rejected'];
const MAX_CORRECTION = 1000;

export function createFeedbackRepo(db, caseFile) {
  const get = (messageId) => db.prepare('SELECT * FROM feedback WHERE message_id = ?').get(messageId) ?? null;
  const answer = (messageId) => db.prepare(`SELECT * FROM messages WHERE id = ? AND role = 'assistant'
    AND status IN ('done', 'error')`).get(messageId) ?? null;

  return {
    get,
    /** rating up | down | null (null removes it). A thumbs-down makes a candidate; a thumbs-up clears one. */
    rate(messageId, { rating, correction } = {}) {
      if (!answer(messageId)) return null;
      if (rating === null) {
        const old = get(messageId);
        if (old?.case_status === 'accepted') throw new ValidationError('this answer is already an eval case: rate it up or down instead');
        db.prepare('DELETE FROM feedback WHERE message_id = ?').run(messageId);
        return { message_id: messageId, rating: null };
      }
      if (rating !== 'up' && rating !== 'down') throw new ValidationError('rating: up, down or null');
      if (correction !== undefined && correction !== null && typeof correction !== 'string') throw new ValidationError('correction: text');
      const note = correction?.trim() ? correction.trim() : null;
      if (note && note.length > MAX_CORRECTION) throw new ValidationError(`correction: at most ${MAX_CORRECTION} characters`);
      const old = get(messageId), t = now();
      const keep = old?.case_status === 'accepted' || old?.case_status === 'rejected';
      const caseStatus = keep ? old.case_status : rating === 'down' ? 'candidate' : 'none';
      db.prepare(`INSERT INTO feedback (message_id, rating, correction, case_status, created_at, updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(message_id) DO UPDATE SET rating = excluded.rating, correction = excluded.correction,
          case_status = excluded.case_status, updated_at = excluded.updated_at`)
        .run(messageId, rating, correction === undefined ? old?.correction ?? null : note, caseStatus, t, t);
      return get(messageId);
    },
    /** Ratings with the question and answer they belong to, newest first. */
    list({ caseStatus = null, conversationId = null } = {}) {
      if (caseStatus !== null && !STATUSES.includes(caseStatus)) throw new ValidationError(`status: one of ${STATUSES.join(', ')}`);
      const where = [], args = [];
      if (caseStatus) { where.push('f.case_status = ?'); args.push(caseStatus); }
      if (conversationId) { where.push('m.conversation_id = ?'); args.push(conversationId); }
      return db.prepare(`SELECT f.*, m.conversation_id, m.content AS answer, m.skill, m.skill_version, m.prompts_version, m.model,
          (SELECT q.content FROM messages q WHERE q.conversation_id = m.conversation_id AND q.role = 'user' AND q.seq < m.seq
            ORDER BY q.seq DESC LIMIT 1) AS question
        FROM feedback f JOIN messages m ON m.id = f.message_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY f.updated_at DESC`).all(...args);
    },
    /** A candidate → a synthetic-safe case appended to the case file. → { feedback, case }. */
    accept(messageId, body) {
      const row = get(messageId);
      if (!row) return null;
      if (row.case_status !== 'candidate') throw new ValidationError(`only a candidate can become a case (this one is ${row.case_status})`);
      const c = checkCase(body);
      const m = answer(messageId);
      const written = caseFile.append({ ...c, from: { skill: m.skill, skill_version: m.skill_version,
        prompts_version: m.prompts_version, rated_on: row.updated_at.slice(0, 10) } });
      db.prepare(`UPDATE feedback SET case_status = 'accepted', case_id = ?, updated_at = ? WHERE message_id = ?`)
        .run(written.id, now(), messageId);
      return { feedback: get(messageId), case: written };
    },
    reject(messageId) {
      const row = get(messageId);
      if (!row) return null;
      if (row.case_status !== 'candidate') throw new ValidationError(`only a candidate can be rejected (this one is ${row.case_status})`);
      db.prepare(`UPDATE feedback SET case_status = 'rejected', updated_at = ? WHERE message_id = ?`).run(now(), messageId);
      return get(messageId);
    },
  };
}
