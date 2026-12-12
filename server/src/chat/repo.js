// SQL for conversations, messages and model-call traces.
import { newId } from './ids.js';

const now = () => new Date().toISOString();
const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const bool = (v) => (v === undefined || v === null ? null : v ? 1 : 0);

/** Words of a search box → an FTS5 query: each word as a quoted prefix term, all required. */
function ftsQuery(q) {
  const words = String(q ?? '').match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, 8).map((w) => `"${w}"*`).join(' ');
}

function messageView(m) {
  if (!m) return null;
  const { seq, tool_calls_json, evidence_ids_json, unverified_numbers_json, ...rest } = m;
  return {
    ...rest,
    thinking_requested: m.thinking_requested === null ? null : !!m.thinking_requested,
    thinking: m.thinking === null ? null : !!m.thinking,
    budget_exhausted: m.budget_exhausted === null ? null : !!m.budget_exhausted,
    data_left_laptop: m.data_left_laptop === null ? null : !!m.data_left_laptop,
    tool_calls: tool_calls_json ? JSON.parse(tool_calls_json) : [],
    evidence_ids: evidence_ids_json ? JSON.parse(evidence_ids_json) : [],
    unverified_numbers: unverified_numbers_json ? JSON.parse(unverified_numbers_json) : [],
  };
}

const conversationView = (c) => (c ? { ...c, pinned: !!c.pinned } : null);

export function createChatRepo(db) {
  const getConversation = (id) => conversationView(db.prepare('SELECT * FROM conversations WHERE id = ?').get(id));
  const getMessage = (id) => messageView(db.prepare('SELECT * FROM messages WHERE id = ?').get(id));

  return {
    getConversation,
    createConversation({ title = 'New conversation', titleSource = 'auto' } = {}) {
      const id = newId('c'), t = now();
      db.prepare('INSERT INTO conversations (id, title, title_source, created_at, updated_at) VALUES (?,?,?,?,?)')
        .run(id, title, titleSource, t, t);
      return getConversation(id);
    },
    /** q: search words (FTS over messages, plus a title match). Pinned first, then most recent. */
    listConversations({ q = null, limit = 100 } = {}) {
      const select = `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count FROM conversations c`;
      const fts = q ? ftsQuery(q) : '';
      if (!q || !fts) return db.prepare(`${select} ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ?`).all(limit).map(conversationView);
      const like = `%${q.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      return db.prepare(`${select} WHERE c.title LIKE ? ESCAPE '\\' OR c.id IN (
          SELECT m.conversation_id FROM messages_fts f JOIN messages m ON m.seq = f.rowid WHERE messages_fts MATCH ?)
        ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ?`).all(like, fts, limit).map(conversationView);
    },
    updateConversation(id, { title, pinned }) {
      if (title !== undefined) db.prepare(`UPDATE conversations SET title = ?, title_source = 'user' WHERE id = ?`).run(title, id);
      if (pinned !== undefined) db.prepare('UPDATE conversations SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
      return getConversation(id);
    },
    /** A machine-written title: stored only while the title is still automatic, never over a rename. */
    setAutoTitle: (id, title) => db.prepare(`UPDATE conversations SET title = ? WHERE id = ? AND title_source = 'auto'`)
      .run(title, id).changes > 0,
    touchConversation: (id) => db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), id),
    deleteConversation: (id) => db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes > 0,

    getMessage,
    addMessage({ conversationId, role, content = '', status = 'done', thinkingRequested = null }) {
      const id = newId('m');
      db.prepare(`INSERT INTO messages (id, conversation_id, role, content, status, thinking_requested, created_at)
        VALUES (?,?,?,?,?,?,?)`).run(id, conversationId, role, content, status, bool(thinkingRequested), now());
      return getMessage(id);
    },
    /** Record how an assistant turn ended (done, error or aborted) and what it produced. */
    finishMessage(id, f) {
      db.prepare(`UPDATE messages SET content = ?, status = ?, skill = ?, model = ?, thinking = ?, budget_exhausted = ?,
          data_left_laptop = ?, tool_calls_json = ?, evidence_ids_json = ?, unverified_numbers_json = ?, error_code = ?,
          error = ?, skill_version = ?, prompts_version = ?, cached_from = ?, finished_at = ? WHERE id = ?`)
        .run(f.content ?? '', f.status, f.skill ?? null, f.model ?? null, bool(f.thinking), bool(f.budget_exhausted),
          bool(f.data_left_laptop), json(f.tool_calls), json(f.evidence_ids), json(f.unverified_numbers),
          f.error_code ?? null, f.error ?? null, f.skill_version ?? null, f.prompts_version ?? null,
          f.cached_from ?? null, now(), id);
      return getMessage(id);
    },
    messages: (conversationId) => db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq')
      .all(conversationId).map(messageView),
    /** Turns left 'streaming' by a server stop are marked aborted at start-up. */
    abortStale: () => db.prepare(`UPDATE messages SET status = 'aborted', finished_at = ? WHERE status = 'streaming'`).run(now()).changes,

    addTrace(t) {
      db.prepare(`INSERT INTO traces (conversation_id, message_id, kind, provider, model, prompt_tokens, completion_tokens,
          cache_tokens, ttft_ms, total_ms, tool_calls, outcome, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(t.conversation_id ?? null, t.message_id ?? null, t.kind ?? 'chat', t.provider ?? null, t.model ?? null,
          t.prompt_tokens ?? null, t.completion_tokens ?? null, t.cache_tokens ?? null, t.ttft_ms ?? null, t.total_ms ?? null,
          t.tool_calls ?? null, t.outcome ?? null, now());
    },
    traces: (messageId) => db.prepare('SELECT * FROM traces WHERE message_id = ? ORDER BY id').all(messageId),
  };
}
