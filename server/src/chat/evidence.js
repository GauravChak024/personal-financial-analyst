// Every tool call's full result. The model sees a short version; the evidence panel shows all of it.
import { newId } from './ids.js';

export function createEvidenceRepo(db) {
  const exists = {
    conversation: db.prepare('SELECT 1 FROM conversations WHERE id = ?'),
    message: db.prepare('SELECT conversation_id FROM messages WHERE id = ?'),
  };
  const insert = db.prepare(`INSERT INTO evidence (id, conversation_id, message_id, tool, args_json, sql, result_json,
    row_count, error, ms, client, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);

  function link(conversationId, messageId) {
    const msg = messageId ? exists.message.get(messageId) : null;
    if (msg) return { conversation_id: msg.conversation_id, message_id: messageId };
    const conv = conversationId && exists.conversation.get(conversationId) ? conversationId : null;
    return { conversation_id: conv, message_id: null };
  }

  return {
    save({ conversationId = null, messageId = null, tool, args, result, ms = null, client = 'agent' }) {
      const id = newId('e');
      const l = link(conversationId, messageId);
      insert.run(id, l.conversation_id, l.message_id, tool, JSON.stringify(args ?? {}), result?.sql ?? null,
        JSON.stringify(result), Array.isArray(result?.rows) ? result.rows.length : null, result?.error ?? null, ms, client,
        new Date().toISOString());
      return id;
    },
    get(id) {
      const r = db.prepare('SELECT * FROM evidence WHERE id = ?').get(id);
      if (!r) return null;
      const { args_json, result_json, ...rest } = r;
      return { ...rest, args: JSON.parse(args_json), result: JSON.parse(result_json) };
    },
    forMessage: (messageId) => db.prepare(`SELECT id, tool, row_count, error, ms, created_at FROM evidence
      WHERE message_id = ? ORDER BY created_at`).all(messageId),
  };
}
