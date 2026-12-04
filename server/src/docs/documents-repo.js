// SQL for documents.

export const COLLECTIONS = ['personal', 'tax-rules', 'web-cache'];
export const DOC_TYPES = ['policy', 'agreement', 'certificate', 'faq', 'act', 'circular', 'instructions', 'web_page', 'other'];
export const STATUSES = ['queued', 'ingesting', 'ready', 'failed'];

const SETTABLE = new Set(['title', 'file_path', 'mime', 'size_bytes', 'content_hash', 'status', 'chunks', 'parents',
  'tokens', 'pages', 'valid_from', 'valid_until', 'embed_model', 'warnings_json', 'error', 'error_code', 'watched', 'last_checked_at']);

const parse = (r) => {
  if (!r) return null;
  const { warnings_json, watched, ...rest } = r;
  return { ...rest, watched: watched === 1, warnings: warnings_json ? JSON.parse(warnings_json) : [] };
};

export function createDocumentsRepo(db, now = () => new Date().toISOString()) {
  const q = {
    insert: db.prepare(`INSERT INTO documents (collection, doc_type, tax_year, title, file_name, source_url, mime,
      size_bytes, content_hash, watched, valid_from, valid_until, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    get: db.prepare('SELECT * FROM documents WHERE id = ?'),
    byHash: db.prepare('SELECT * FROM documents WHERE content_hash = ? AND collection = ?'),
    byUrl: db.prepare('SELECT * FROM documents WHERE source_url = ? AND collection = ?'),
    remove: db.prepare('DELETE FROM documents WHERE id = ?'),
    counts: db.prepare('SELECT status, COUNT(*) AS n FROM documents GROUP BY status'),
  };

  function list({ collection, status, doc_type, tax_year } = {}) {
    const where = [], params = [];
    for (const [col, v] of [['collection', collection], ['status', status], ['doc_type', doc_type], ['tax_year', tax_year]]) {
      if (v) { where.push(`${col} = ?`); params.push(v); }
    }
    return db.prepare(`SELECT * FROM documents ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC`)
      .all(...params).map(parse);
  }

  return {
    /** → the new document's id */
    create: (d) => Number(q.insert.run(d.collection, d.doc_type, d.tax_year ?? null, d.title, d.file_name ?? null,
      d.source_url ?? null, d.mime, d.size_bytes, d.content_hash, d.watched ? 1 : 0,
      d.valid_from ?? null, d.valid_until ?? null, now(), now()).lastInsertRowid),
    get: (id) => parse(q.get.get(id)),
    byHash: (hash, collection) => parse(q.byHash.get(hash, collection)),
    byUrl: (url, collection) => parse(q.byUrl.get(url, collection)),
    list,
    /** Update the named columns (only known ones) and updated_at. */
    update(id, fields) {
      const cols = Object.keys(fields).filter((k) => SETTABLE.has(k));
      if (!cols.length) return;
      const values = cols.map((k) => (k === 'watched' ? (fields[k] ? 1 : 0) : fields[k] ?? null));
      db.prepare(`UPDATE documents SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...values, now(), id);
    },
    remove: (id) => q.remove.run(id).changes > 0,
    counts: () => Object.fromEntries(q.counts.all().map((r) => [r.status, r.n])),
    /** Ready documents whose vectors were made with another embedding model than `model` (unknown = left alone). */
    staleEmbeddings: (model) => db.prepare(`SELECT id FROM documents WHERE status = 'ready'
      AND embed_model IS NOT NULL AND embed_model <> ? ORDER BY id`).all(model).map((r) => r.id),
    /** Watched URL documents not checked since `before` (ISO time). */
    dueForRecheck: (before) => db.prepare(`SELECT id FROM documents WHERE watched = 1 AND source_url IS NOT NULL
      AND (last_checked_at IS NULL OR last_checked_at < ?) ORDER BY id`).all(before).map((r) => r.id),
    /** Ids of documents in `ids` that exist and are ready (search results for anything else are dropped). */
    readyIds: (ids) => new Set(ids.length ? db.prepare(`SELECT id FROM documents WHERE status = 'ready'
      AND id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => r.id) : []),
  };
}
