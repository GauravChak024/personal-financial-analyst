// Retrains on the user's fixes. Requests made during a run are merged into one more run.

export function createTrainer({ repo, categories, worker }) {
  let running = null, dirty = false, last = null;

  async function runOnce() {
    const started = Date.now();
    const labels = repo.labelsForTraining();
    try {
      if (!worker) throw Object.assign(new Error('no categoriser worker configured'), { code: 'worker_unavailable' });
      const res = await worker.train({ labels, categories: categories.forWorker().map(({ id, name }) => ({ id, name })) });
      repo.saveTrainResult(res, labels.length);
      last = { at: new Date().toISOString(), ok: true, ms: Date.now() - started, labels: labels.length,
        examples_indexed: res.examples_indexed ?? null, candidate: res.candidate?.version ?? null,
        active: res.active?.version ?? null, promoted: !!res.promoted, reason: res.reason ?? null };
    } catch (e) {
      last = { at: new Date().toISOString(), ok: false, ms: Date.now() - started, labels: labels.length,
        error: `${e.code ?? 'error'}: ${e.message}` };
    }
  }

  /** Start a run (or queue one more if a run is in flight); resolves when training is idle again. */
  function schedule() {
    if (running) { dirty = true; return running; }
    running = (async () => {
      do { dirty = false; await runOnce(); } while (dirty);
      running = null;
    })();
    return running;
  }

  return {
    schedule,
    idle: () => running ?? Promise.resolve(),
    status: () => ({ running: !!running, last }),
  };
}
