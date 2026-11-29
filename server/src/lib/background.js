// Small jobs after an answer (titles, memory, compaction): one at a time, only while no chat is running.

/** run(job) → the result to remember; return { skipped: why } when there was nothing to do. */
export function createBackgroundQueue({ name, gate = null, enabled = true, run }) {
  let chain = Promise.resolve();
  const stats = { done: 0, skipped: 0, failed: 0, last: null };

  async function work(job) {
    await gate?.whenIdle();
    const started = Date.now();
    const result = await run(job);
    stats[result.skipped ? 'skipped' : 'done'] += 1;
    stats.last = { ...result, ms: Date.now() - started };
  }

  return {
    add(job) {
      if (!enabled) return;
      chain = chain.then(() => work(job)).catch((e) => {
        stats.failed += 1;
        stats.last = { error: e.message };
        console.error(`${name}:`, e.message);
      });
    },
    idle: () => chain,
    status: () => ({ enabled, ...stats }),
  };
}
