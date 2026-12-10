// SQL for reports, saved section by section so a restart can carry on.

const now = () => new Date().toISOString();

function view(row, withSections = true) {
  if (!row) return null;
  const { sections_json, ...rest } = row;
  const sections = JSON.parse(sections_json);
  return { ...rest, sections_done: sections.filter((s) => s.done).length, sections_total: sections.length,
    ...(withSections ? { sections } : { report_md: undefined }) };
}

export function createReportsRepo(db) {
  const raw = (id) => db.prepare('SELECT * FROM reports WHERE id = ?').get(id) ?? null;
  return {
    get: (id) => view(raw(id)),
    list: () => db.prepare('SELECT * FROM reports ORDER BY id DESC LIMIT 100').all().map((r) => view(r, false)),
    create(taxYear, sections) {
      const id = Number(db.prepare(`INSERT INTO reports (tax_year, status, stage, sections_json, created_at) VALUES (?,?,?,?,?)`)
        .run(taxYear, 'queued', 'queued', JSON.stringify(sections), now()).lastInsertRowid);
      return view(raw(id));
    },
    /** The next report to work on: one left running by a stopped server first, then the oldest queued. */
    next: () => view(db.prepare(`SELECT * FROM reports WHERE status IN ('running','queued')
      ORDER BY status = 'running' DESC, id LIMIT 1`).get() ?? null),
    update(id, fields) {
      const cols = Object.keys(fields);
      if (!cols.length) return;
      const vals = cols.map((c) => (c === 'sections' ? JSON.stringify(fields[c]) : fields[c]));
      db.prepare(`UPDATE reports SET ${cols.map((c) => `${c === 'sections' ? 'sections_json' : c} = ?`).join(', ')} WHERE id = ?`)
        .run(...vals, id);
    },
    status: (id) => raw(id)?.status ?? null,
    remove: (id) => db.prepare('DELETE FROM reports WHERE id = ?').run(id).changes > 0,
  };
}
