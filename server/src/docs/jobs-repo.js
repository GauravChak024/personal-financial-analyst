// SQL for the jobs table (migration 009). The runner (jobs.js) owns the life cycle; this file only reads and writes.

export const JOB_TYPES = ['ingest', 'recheck_url', 'reindex', 'delete'];

const parse = (r) => {
  if (!r) return null;
  const { payload_json, result_json, ...rest } = r;
  return { ...rest, payload: JSON.parse(payload_json), result: result_json ? JSON.parse(result_json) : null };
};

export function createJobsRepo(db) {
  const q = {
    insert: db.prepare(`INSERT INTO jobs (type, priority, document_id, payload_json, created_at) VALUES (?,?,?,?,?)`),
    get: db.prepare('SELECT * FROM jobs WHERE id = ?'),
    // Due = queued and past its backoff. Highest priority first, then oldest.
    nextDue: db.prepare(`SELECT * FROM jobs WHERE status = 'queued' AND (run_after IS NULL OR run_after <= ?)
      ORDER BY priority DESC, id LIMIT 1`),
    nextWake: db.prepare(`SELECT MIN(run_after) AS t FROM jobs WHERE status = 'queued' AND run_after IS NOT NULL`),
    start: db.prepare(`UPDATE jobs SET status = 'running', attempts = attempts + 1, started_at = ?, progress = 0,
      error = NULL WHERE id = ? AND status = 'queued'`),
    progress: db.prepare('UPDATE jobs SET progress = ? WHERE id = ?'),
    done: db.prepare(`UPDATE jobs SET status = 'done', progress = 100, result_json = ?, finished_at = ? WHERE id = ?`),
    failed: db.prepare(`UPDATE jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`),
    retry: db.prepare(`UPDATE jobs SET status = 'queued', error = ?, run_after = ? WHERE id = ?`),
    recover: db.prepare(`UPDATE jobs SET status = 'queued', run_after = NULL WHERE status = 'running'`),
    open: db.prepare(`SELECT * FROM jobs WHERE type = ? AND status IN ('queued','running') ORDER BY id`),
    openForDoc: db.prepare(`SELECT * FROM jobs WHERE document_id = ? AND status IN ('queued','running') ORDER BY id`),
  };

  return {
    create: ({ type, priority = 0, documentId = null, payload = {} }, at) =>
      Number(q.insert.run(type, priority, documentId, JSON.stringify(payload), at).lastInsertRowid),
    get: (id) => parse(q.get.get(id)),
    nextDue: (at) => parse(q.nextDue.get(at)),
    nextWake: () => q.nextWake.get().t,
    /** → true if this call moved the job from queued to running */
    start: (id, at) => q.start.run(at, id).changes > 0,
    progress: (id, pct) => q.progress.run(Math.max(0, Math.min(100, Math.round(pct))), id),
    done: (id, result, at) => q.done.run(result === undefined ? null : JSON.stringify(result), at, id),
    failed: (id, error, at) => q.failed.run(error, at, id),
    retry: (id, error, runAfter) => q.retry.run(error, runAfter, id),
    /** Jobs left running by a stopped server go back to the queue. → how many */
    recover: () => q.recover.run().changes,
    open: (type) => q.open.all(type).map(parse),
    openForDoc: (documentId) => q.openForDoc.all(documentId).map(parse),
    /** document id → its oldest open job (the one the list shows progress for) */
    openByDocument() {
      const map = new Map();
      for (const j of db.prepare(`SELECT * FROM jobs WHERE document_id IS NOT NULL AND status IN ('queued','running')
        ORDER BY status = 'running' DESC, id`).all().map(parse)) if (!map.has(j.document_id)) map.set(j.document_id, j);
      return map;
    },
    list({ status, type, documentId, limit = 50 } = {}) {
      const where = [], params = [];
      if (status) { where.push('status = ?'); params.push(status); }
      if (type) { where.push('type = ?'); params.push(type); }
      if (documentId) { where.push('document_id = ?'); params.push(documentId); }
      return db.prepare(`SELECT * FROM jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`)
        .all(...params, limit).map(parse);
    },
  };
}
