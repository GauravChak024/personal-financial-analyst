// What the model's SQL may touch, enforced by SQLite itself: the allowed views and functions, nothing else.
import { constants as C } from 'node:sqlite';

/** The views the agent may read. */
export const AGENT_VIEWS = ['v_transactions', 'v_monthly_category', 'v_merchants', 'v_accounts',
  'v_capital_gains', 'v_holdings'];

/** Built-in SQL functions a read-only analytical query needs. Anything else is refused. */
const SQL_FUNCTIONS = new Set([
  // aggregates and window functions
  'count', 'sum', 'total', 'avg', 'min', 'max', 'group_concat', 'string_agg', 'median',
  'row_number', 'rank', 'dense_rank', 'percent_rank', 'cume_dist', 'ntile', 'lag', 'lead',
  'first_value', 'last_value', 'nth_value',
  // scalars
  'abs', 'round', 'sign', 'ceil', 'ceiling', 'floor', 'trunc', 'mod', 'pow', 'power', 'sqrt',
  'coalesce', 'ifnull', 'nullif', 'iif', 'if', 'typeof', 'cast',
  'length', 'lower', 'upper', 'substr', 'substring', 'trim', 'ltrim', 'rtrim', 'replace', 'instr',
  'printf', 'format', 'like', 'glob', 'char', 'unicode', 'quote', 'concat', 'concat_ws',
  'date', 'time', 'datetime', 'julianday', 'unixepoch', 'strftime', 'timediff',
]);

/** The tables behind the views, found by asking SQLite rather than listed by hand. */
export function baseTablesOf(db, views = AGENT_VIEWS) {
  const tables = new Set();
  db.setAuthorizer((action, a1) => {
    if (action === C.SQLITE_READ && a1 && !views.includes(a1)) tables.add(a1);
    return C.SQLITE_OK;
  });
  try {
    for (const v of views) db.prepare(`SELECT * FROM ${v}`);
  } finally {
    db.setAuthorizer(null);
  }
  return tables;
}

/** The authorizer callback for run_sql's connection. */
export function sqlAuthorizer({ views = AGENT_VIEWS, baseTables }) {
  const readable = new Set([...views, ...baseTables]);
  return (action, a1, a2, dbName) => {
    switch (action) {
      case C.SQLITE_SELECT:
      case C.SQLITE_RECURSIVE:
        return C.SQLITE_OK;
      case C.SQLITE_READ:
        // A CTE's own rows are reported with no database name; real tables always say 'main' or 'temp'.
        if (dbName == null) return C.SQLITE_OK;
        return dbName === 'main' && readable.has(a1) ? C.SQLITE_OK : C.SQLITE_DENY;
      case C.SQLITE_FUNCTION:
        return SQL_FUNCTIONS.has(String(a2).toLowerCase()) ? C.SQLITE_OK : C.SQLITE_DENY;
      default:
        return C.SQLITE_DENY;
    }
  };
}
