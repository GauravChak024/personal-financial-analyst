// Titles new conversations in the background. A title the user typed is never replaced.
import { modelOrReason } from '../providers/targets.js';
import { createBackgroundQueue } from '../lib/background.js';

export function createTitleWriter({ repo, providers, gate = null, client = null }) {
  const queue = createBackgroundQueue({ name: 'title', gate, enabled: !!client,
    async run({ conversationId, question }) {
      const { llm, skipped } = modelOrReason(providers, 'titles', { rows: true, maxTimeoutMs: 30_000 });
      if (skipped) return { conversation_id: conversationId, skipped };
      const title = await client.title(llm, question);
      if (!title) throw new Error('the model returned an empty title');
      if (!repo.setAutoTitle(conversationId, title)) return { conversation_id: conversationId, skipped: 'the user renamed it' };
      return { conversation_id: conversationId, title };
    } });
  return { afterFirstAnswer: (conversationId, question) => queue.add({ conversationId, question }), idle: queue.idle, status: queue.status };
}
