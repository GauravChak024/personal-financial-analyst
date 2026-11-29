// First check on the model's SQL: one SELECT over the allowed views, with an error the model can act on.
// sql-policy.js enforces the same inside SQLite, so a trick that passes here still fails there.

export class SqlGuardError extends Error {}

const MAX_SQL_CHARS = 8000;

// REPLACE is left out on purpose: replace() is a common string function, and REPLACE INTO is refused by the
// authorizer (and by the read-only connection) anyway.
const NOT_ALLOWED = new Set(['insert', 'update', 'delete', 'drop', 'create', 'alter', 'attach', 'detach', 'pragma',
  'vacuum', 'reindex', 'analyze', 'begin', 'commit', 'rollback', 'savepoint', 'release', 'load_extension', 'returning']);

/** Split SQL into tokens: { type: word | ident | string | number | param | punct, text }. Comments are dropped. */
function tokenize(sql) {
  const out = [];
  let i = 0;
  const n = sql.length;
  const fail = (msg) => { throw new SqlGuardError(msg); };
  const quoted = (close, type) => {
    let j = i + 1, text = '';
    for (;;) {
      if (j >= n) fail(type === 'string' ? 'unterminated string literal' : 'unterminated quoted name');
      if (sql[j] === close) {
        if (close !== ']' && sql[j + 1] === close) { text += close; j += 2; continue; }   // '' or "" escape
        break;
      }
      text += sql[j++];
    }
    out.push({ type, text });
    i = j + 1;
  };
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue; }
    if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) fail('unterminated /* comment');
      i = end + 2;
      continue;
    }
    if (c === "'") { quoted("'", 'string'); continue; }
    if (c === '"') { quoted('"', 'ident'); continue; }
    if (c === '`') { quoted('`', 'ident'); continue; }
    if (c === '[') { quoted(']', 'ident'); continue; }
    const word = /^[A-Za-z_\u0080-￿][A-Za-z0-9_$\u0080-￿]*/.exec(sql.slice(i, i + 200));
    if (word) { out.push({ type: 'word', text: word[0] }); i += word[0].length; continue; }
    const num = /^(?:0x[0-9a-f]+|\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)/i.exec(sql.slice(i, i + 100));
    if (num) { out.push({ type: 'number', text: num[0] }); i += num[0].length; continue; }
    if ('?:@$'.includes(c) && /[A-Za-z0-9_]/.test(sql[i + 1] ?? '') || c === '?') {
      out.push({ type: 'param', text: c });
      i++;
      continue;
    }
    out.push({ type: 'punct', text: c });
    i++;
  }
  return out;
}

/** Returns the statement to run. forbidden: names of everything in the database except the allowed views. */
export function checkSql(sql, { views, forbidden = new Set() }) {
  if (typeof sql !== 'string' || !sql.trim()) throw new SqlGuardError('sql: give one SELECT statement');
  if (sql.length > MAX_SQL_CHARS) throw new SqlGuardError(`sql: at most ${MAX_SQL_CHARS} characters`);
  const tokens = tokenize(sql);

  const semis = tokens.map((t, i) => (t.type === 'punct' && t.text === ';' ? i : -1)).filter((i) => i >= 0);
  const lastReal = tokens.findLastIndex((t) => !(t.type === 'punct' && t.text === ';'));
  if (semis.some((i) => i < lastReal)) throw new SqlGuardError('only one statement is allowed (remove the ";" in the middle)');
  if (lastReal < 0) throw new SqlGuardError('sql: give one SELECT statement');

  const first = tokens[0];
  if (first.type !== 'word' || !['select', 'with'].includes(first.text.toLowerCase())) {
    throw new SqlGuardError('only SELECT (or WITH … SELECT) is allowed');
  }
  const viewList = views.join(', ');
  for (const t of tokens) {
    if (t.type === 'param') throw new SqlGuardError('write values into the SQL directly; parameters (?, :name) are not supported');
    if (t.type !== 'word' && t.type !== 'ident') continue;
    const name = t.text.toLowerCase();
    if (t.type === 'word' && NOT_ALLOWED.has(name)) {
      throw new SqlGuardError(`"${t.text}" is not allowed: run_sql is read-only (one SELECT over ${viewList})`);
    }
    if (name.startsWith('sqlite_') || name.startsWith('pragma_')) {
      throw new SqlGuardError(`"${t.text}" can't be read; the schema is in get_schema`);
    }
    if (forbidden.has(name)) throw new SqlGuardError(`"${t.text}" can't be read here; query the views instead: ${viewList}`);
  }
  // Return the original text (comments and all) up to the last real token, so "sql (as run)" matches what was sent.
  return sql.trim().replace(/;[\s;]*$/, '').trim();
}
