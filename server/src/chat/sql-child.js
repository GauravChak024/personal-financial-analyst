// Runs the model's SQL in its own process on a read-only connection. A process, because SQLite can't be interrupted from a
// worker thread and a runaway query has to be killed.
import { DatabaseSync } from 'node:sqlite';
import { AGENT_VIEWS, baseTablesOf, sqlAuthorizer } from './sql-policy.js';
import { checkSql, SqlGuardError } from './sql-guard.js';

let fileConn = null;

function restrict(db) {
  db.enableDefensive(true);
  db.exec('PRAGMA query_only = 1');
  const baseTables = baseTablesOf(db);
  const names = db.prepare(`SELECT lower(name) AS name FROM sqlite_schema WHERE type IN ('table','view')`).all().map((r) => r.name);
  const forbidden = new Set(names.filter((n) => !AGENT_VIEWS.includes(n)));
  db.setAuthorizer(sqlAuthorizer({ baseTables }));
  return { db, forbidden };
}

function connection(msg) {
  if (msg.bytes) {
    const db = new DatabaseSync(':memory:');
    db.deserialize(msg.bytes);
    return restrict(db);
  }
  if (!fileConn || fileConn.path !== msg.path) {
    fileConn?.conn.db.close();
    fileConn = { path: msg.path, conn: restrict(new DatabaseSync(msg.path, { readOnly: true, allowExtension: false })) };
  }
  return fileConn.conn;
}

/** → { columns, rows (arrays), truncated, sql } or { error } */
function run(msg) {
  let conn;
  try {
    conn = connection(msg);
    const sql = checkSql(msg.sql, { views: AGENT_VIEWS, forbidden: conn.forbidden });
    let stmt;
    try {
      stmt = conn.db.prepare(sql);
    } catch (e) {
      // "not authorized" from the authorizer: say what is allowed instead.
      if (/not authori[sz]ed|is prohibited/i.test(e.message)) {
        throw new SqlGuardError(`not allowed: only SELECT over ${AGENT_VIEWS.join(', ')} with common functions`);
      }
      throw e;
    }
    stmt.setReturnArrays(true);
    const columns = stmt.columns().map((c) => c.name);
    const rows = [];
    let truncated = false;
    for (const row of stmt.iterate()) {
      if (rows.length === msg.rowLimit) { truncated = true; break; }
      rows.push(row);
    }
    return { columns, rows, truncated, sql };
  } catch (e) {
    return { error: e instanceof SqlGuardError ? e.message : String(e.message ?? e).replace(/^SQLITE_\w+:\s*/, '') };
  } finally {
    if (msg.bytes && conn) conn.db.close();
  }
}

process.on('message', (msg) => {
  if (msg?.type !== 'run') return;
  process.send({ id: msg.id, ...run(msg) });
});
process.on('disconnect', () => process.exit(0));
