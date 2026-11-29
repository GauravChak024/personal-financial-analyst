// Runs the model's SQL in a child process and kills it at the time limit. Errors come back as results, not exceptions.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./sql-child.js', import.meta.url));

export function createSqlRunner({ path = null, snapshot = null, timeoutMs = 3000, rowLimit = 500 }) {
  if (!path && !snapshot) throw new Error('sql runner: give a database path or a snapshot function');
  let child = null, nextId = 1, chain = Promise.resolve();
  const pending = new Map();

  function spawn() {
    const c = fork(CHILD, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: [] });
    c.on('message', (m) => { pending.get(m.id)?.resolve(m); pending.delete(m.id); });
    c.on('exit', () => {
      if (child === c) child = null;
      for (const [id, p] of pending) {
        if (p.child !== c) continue;   // a killed process exits late: don't fail the next query, sent to a new one
        p.resolve({ id, error: 'the SQL process stopped unexpectedly' });
        pending.delete(id);
      }
    });
    c.unref();          // an idle child never keeps the server (or a test run) alive
    c.channel?.unref();
    return c;
  }

  function runOne(sql) {
    child ??= spawn();
    const c = child, id = nextId++;
    const started = Date.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        c.kill('SIGKILL');
        if (child === c) child = null;
        resolve({ error: `the query ran longer than ${timeoutMs / 1000} s and was stopped; make it simpler ` +
          '(fewer joins, a date range, or a ready-made view such as v_monthly_category)', timed_out: true });
      }, timeoutMs);
      pending.set(id, { child: c, resolve: (m) => { clearTimeout(timer); const { id: _, ...rest } = m; resolve(rest); } });
      c.send({ type: 'run', id, sql, rowLimit, path, bytes: snapshot ? snapshot() : undefined });
    }).then((r) => ({ ...r, ms: Date.now() - started }));
  }

  return {
    /** → { columns, rows, truncated, sql, ms } or { error, ms } */
    run(sql) {
      const p = chain.then(() => runOne(sql));
      chain = p.catch(() => {});
      return p;
    },
    rowLimit,
    close() { child?.kill(); child = null; },
  };
}
