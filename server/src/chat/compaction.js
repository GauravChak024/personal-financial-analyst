// After an answer, asks the worker to fold older questions into a summary if the context got big.
import { modelFor } from '../providers/targets.js';
import { createBackgroundQueue } from '../lib/background.js';

export function createCompactor({ providers, gate = null, worker, fraction = 0.6 }) {
  const queue = createBackgroundQueue({ name: 'compaction', gate, enabled: !!worker?.compact,
    async run(conversationId) {
      const { llm } = modelFor(providers, 'chat', { maxTimeoutMs: 60_000 });
      const { compacted, reason, ...rest } = await worker.compact({ conversation_id: conversationId, fraction, llm });
      return { conversation_id: conversationId, compacted, reason, ...rest };
    } });
  return { afterAnswer: queue.add, idle: queue.idle, status: queue.status };
}
