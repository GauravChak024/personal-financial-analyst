// Background jobs, one at a time, stored in app.db so a restart carries on. A passing failure is retried, others aren't.
import { createJobsRepo, JOB_TYPES } from './jobs-repo.js';

/** A failure that retrying cannot fix (an unsupported file, a refused URL). */
export class PermanentJobError extends Error {
  constructor(message, code = null) {
    super(message);
    this.code = code;
  }
}

const iso = (ms) => new Date(ms).toISOString();

/** handlers: { type: { run(payload, { job, progress }), onFail?(payload, error, { final, job }) } } */
export function createJobRunner({ db, handlers, now = () => Date.now(), maxRetries = 2, retryDelayMs = 30_000,
  retryable = (err) => !(err instanceof PermanentJobError), log = console }) {
  const repo = createJobsRepo(db);
  let stopped = true, draining = false, timer = null;
  let waiters = [];

  function enqueue(type, payload = {}, { priority = 0, documentId = null } = {}) {
    if (!JOB_TYPES.includes(type)) throw new Error(`unknown job type ${type}`);
    const id = repo.create({ type, priority, documentId, payload }, iso(now()));
    kick();
    return repo.get(id);
  }

  function kick() {
    if (stopped || draining) return;
    draining = true;
    setImmediate(drain);
  }

  async function drain() {
    try {
      for (let job = repo.nextDue(iso(now())); job && !stopped; job = repo.nextDue(iso(now()))) await runOne(job);
    } catch (e) {
      log.error('job runner:', e);
    } finally {
      draining = false;
      afterDrain();
    }
  }

  function afterDrain() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (stopped) return settle();
    if (repo.nextDue(iso(now()))) return kick();   // enqueued while the last job was finishing
    const wake = repo.nextWake();
    if (wake) {
      timer = setTimeout(() => { timer = null; kick(); }, Math.max(0, Date.parse(wake) - now()));
      timer.unref?.();
    } else settle();
  }

  function settle() {
    const w = waiters;
    waiters = [];
    for (const resolve of w) resolve();
  }

  async function runOne(job) {
    if (!repo.start(job.id, iso(now()))) return;
    const handler = handlers[job.type];
    const ctx = { job, progress: (pct) => repo.progress(job.id, pct) };
    try {
      if (!handler) throw new PermanentJobError(`no handler for ${job.type} jobs`);
      const result = await handler.run(job.payload, ctx);
      repo.done(job.id, result, iso(now()));
    } catch (err) {
      const message = String(err?.message ?? err).slice(0, 500);
      const retry = retryable(err) && job.attempts < maxRetries;   // job.attempts = attempts before this one
      if (retry) repo.retry(job.id, message, iso(now() + retryDelayMs * (job.attempts + 1)));
      else repo.failed(job.id, message, iso(now()));
      try {
        await handler?.onFail?.(job.payload, err, { final: !retry, job });
      } catch (e) {
        log.error(`job ${job.id} onFail:`, e);
      }
    }
  }

  return {
    enqueue,
    repo,
    /** Recover jobs a stopped server left running, then work through the queue. → how many were recovered */
    start() {
      const recovered = repo.recover();
      stopped = false;
      kick();
      return recovered;
    },
    /** Stop taking new jobs (the one running finishes). */
    stop() {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (!draining) settle();
    },
    /** Resolves when nothing is queued or running (tests, and the e2e check). */
    idle() {
      if (stopped && !draining) return Promise.resolve();
      if (!draining && !repo.nextDue(iso(now())) && !repo.nextWake()) return Promise.resolve();
      return new Promise((resolve) => { waiters.push(resolve); if (!draining) afterDrain(); });
    },
    get running() { return draining; },
  };
}
