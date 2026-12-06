// After an answer, asks the worker if the question held a fact worth remembering. It stays a proposal until the user saves it.
import { modelOrReason } from '../providers/targets.js';
import { createBackgroundQueue } from '../lib/background.js';
import { checkFact, sameFact } from './facts.js';

const MAX_PROPOSALS = 2;

function valid(p) {
  try { checkFact(p ?? {}); return true; } catch { return false; }
}

export function createMemoryExtractor({ repo, providers, gate = null, worker }) {
  const queue = createBackgroundQueue({ name: 'memory', gate, enabled: !!worker?.extractFacts,
    async run({ conversationId, messageId, message }) {
      const { llm, skipped } = modelOrReason(providers, 'chat', { rows: true, maxTimeoutMs: 30_000 });
      if (skipped) return { message_id: messageId, skipped };
      const known = repo.list();
      const existing = known.filter((f) => f.status !== 'dismissed').map(({ key, fact }) => ({ key, fact }));
      const { proposals, skipped: workerSkipped = null } = await worker.extractFacts({ message, existing, llm });
      const fresh = proposals.filter(valid).filter((p) => !known.some((f) => f.key === p.key && sameFact(f.fact, p.fact))).slice(0, MAX_PROPOSALS);
      for (const p of fresh) repo.propose({ key: p.key, fact: p.fact, source: p.source === 'learned' ? 'learned' : 'stated', conversationId, messageId });
      return { message_id: messageId, proposed: fresh.length, worker_skipped: workerSkipped };
    } });
  return { afterAnswer: queue.add, idle: queue.idle, status: queue.status };
}
