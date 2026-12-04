// Hourly upkeep: re-check watched pages, and re-index documents made with another embedding model.
import { PRIORITY } from './service.js';

/** documents: documents service; worker: docs worker client. */
export function createDocsScheduler({ documents, worker, recheckHours = 24, intervalMs = 3_600_000, firstRunMs = 30_000,
  now = () => Date.now(), log = console }) {
  const { docs, runner } = documents;
  let timers = [];

  /** → the recheck jobs queued now */
  function queueRechecks() {
    const before = new Date(now() - recheckHours * 3_600_000).toISOString();
    const queued = [];
    for (const id of docs.dueForRecheck(before)) {
      if (runner.repo.openForDoc(id).some((j) => j.type === 'recheck_url')) continue;
      queued.push(runner.enqueue('recheck_url', { document_id: id }, { priority: PRIORITY.recheck_url, documentId: id }));
    }
    return queued;
  }

  /** Ask the worker which embedding model it uses; queue a reindex of documents made with another. */
  async function checkEmbeddings() {
    let status;
    try {
      status = await worker.ragStatus();
    } catch (e) {
      return { error: e.message };
    }
    const model = typeof status?.embed_model === 'string' && status.embed_model ? status.embed_model : null;
    if (!model) return { error: 'the worker did not say which embedding model it uses' };
    const stale = docs.staleEmbeddings(model);
    const open = runner.repo.open('reindex')[0] ?? null;
    if (!stale.length || open) return { embed_model: model, stale: stale.length, job: open };
    const job = runner.enqueue('reindex', { document_ids: stale, embed_model: model }, { priority: PRIORITY.reindex });
    return { embed_model: model, stale: stale.length, job };
  }

  async function tick() {
    try {
      queueRechecks();
      const e = await checkEmbeddings();
      if (e.job && e.stale) log.log?.(`knowledge base: ${e.stale} documents to re-index for ${e.embed_model}`);
    } catch (e) {
      log.error('docs scheduler:', e);
    }
  }

  return {
    queueRechecks, checkEmbeddings, tick,
    start() {
      const first = setTimeout(tick, firstRunMs);
      const every = setInterval(tick, intervalMs);
      first.unref?.();
      every.unref?.();
      timers = [first, every];
    },
    stop() {
      for (const t of timers) { clearTimeout(t); clearInterval(t); }
      timers = [];
    },
  };
}
