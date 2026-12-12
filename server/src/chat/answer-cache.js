// The same first question on the same data gets the stored answer. "Same" covers the data, the date, the model, the memory
// facts and the app's own code, so a stale answer can't come back.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../config.js';

const CODE_DIRS = ['server/src', 'ai/agent', 'ai/skills', 'ai/rag', 'rules'];
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 24);
const now = () => new Date().toISOString();

/** Case, spacing and the closing punctuation don't make a different question; everything else might. */
export const normalise = (q) => q.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s?.!]+$/, '');

let code = null;
/** One hash over the code, prompts, skills and rules an answer comes from, read once per server start. */
function codeVersion() {
  if (code) return code;
  const h = createHash('sha256');
  for (const dir of CODE_DIRS) {
    const files = readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /\.(js|py|md|json|sql)$/.test(f.name)).map((f) => join(f.parentPath, f.name)).sort();
    for (const f of files) h.update(f).update(readFileSync(f));
  }
  code = h.digest('hex').slice(0, 24);
  return code;
}

export function createAnswerCache({ db, repo, evidence, enabled = true }) {
  const dataVersion = () => db.prepare('SELECT version FROM data_version').get().version;
  const key = (turn) => `${turn.thinking === null ? 'auto' : turn.thinking ? 'think' : 'fast'}|${normalise(turn.message)}`;
  let hits = 0, misses = 0;

  return {
    /** turn: { message, thinking, today, target, memory } → the context hash to look up and, later, to store under. */
    context: ({ today, target, memory }) => hash(JSON.stringify([dataVersion(), today, target.llm.base_url, target.llm.model,
      target.rowsAllowed, memory, codeVersion()])),

    /** The stored answer (a message) for this question, or null. */
    find(turn, context) {
      if (!enabled) return null;
      const row = db.prepare(`SELECT c.question, c.message_id FROM answer_cache c WHERE c.question = ? AND c.context = ?
        AND NOT EXISTS (SELECT 1 FROM feedback f JOIN messages m ON m.id = f.message_id
          WHERE f.rating = 'down' AND (m.id = c.message_id OR m.cached_from = c.message_id))`).get(key(turn), context);
      if (!row) { misses += 1; return null; }
      db.prepare('UPDATE answer_cache SET hits = hits + 1, last_hit_at = ? WHERE question = ?').run(now(), row.question);
      hits += 1;
      return repo.getMessage(row.message_id);
    },

    /** Keep a finished answer, unless it is one that shouldn't be repeated or the data changed while it was written. */
    store(turn, context, message) {
      if (!enabled || message.status !== 'done' || !message.content.trim() || message.budget_exhausted || message.unverified_numbers.length) return false;
      if (this.context(turn) !== context) return false;
      db.prepare(`INSERT INTO answer_cache (question, context, message_id, created_at) VALUES (?,?,?,?)
        ON CONFLICT(question) DO UPDATE SET context = excluded.context, message_id = excluded.message_id, hits = 0,
          created_at = excluded.created_at, last_hit_at = NULL`).run(key(turn), context, message.id, now());
      return true;
    },

    /** Copy a stored answer's tool calls and evidence to a new message → { tool_calls, evidence_ids }. */
    copyEvidence(from, to) {
      const ids = new Map();
      for (const old of new Set([...from.evidence_ids, ...from.tool_calls.map((c) => c.evidence_id)].filter(Boolean))) {
        const e = evidence.get(old);
        if (e) ids.set(old, evidence.save({ conversationId: to.conversation_id, messageId: to.id, tool: e.tool, args: e.args, result: e.result, ms: e.ms }));
      }
      const moved = (id) => ids.get(id) ?? null;
      return { tool_calls: from.tool_calls.map((c) => ({ ...c, evidence_id: moved(c.evidence_id) })),
        evidence_ids: from.evidence_ids.map(moved).filter(Boolean) };
    },

    status: () => ({ enabled, entries: db.prepare('SELECT COUNT(*) AS n FROM answer_cache').get().n, hits, misses }),
  };
}

/** The turns of a conversation the agent never saw (answered from the cache), for it to take into its history. */
export function unseenTurns(messages) {
  const out = [];
  messages.forEach((m, i) => {
    if (m.role !== 'assistant' || !m.cached_from || m.status !== 'done') return;
    const question = messages.slice(0, i).findLast((q) => q.role === 'user');
    if (question) out.push({ question: question.content, answer: m.content, tools: m.tool_calls.map((c) => ({ name: c.name, args: c.args,
      summary: c.summary, evidence_id: c.evidence_id })) });
  });
  return out;
}
