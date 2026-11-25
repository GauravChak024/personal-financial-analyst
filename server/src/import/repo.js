// SQL for layouts, imports and transactions.

const now = () => new Date().toISOString();
const parse = (s) => (s ? JSON.parse(s) : null);

export function createImportRepo(db) {
  return {
    // ── layout profiles ─────────────────────────────────────────────────────
    getProfile(fingerprint) {
      const r = db.prepare('SELECT * FROM layout_profiles WHERE fingerprint = ?').get(fingerprint);
      return r ? { ...r, profile: JSON.parse(r.profile_json), verified: !!r.verified } : null;
    },
    /** Save an inferred profile; never downgrades or replaces a verified one, unless `replace` (a re-read layout that passed the check). */
    saveProfile(fingerprint, profile, { bankHint = null, verified = false, replace = false } = {}) {
      const t = now();
      if (replace) db.prepare('UPDATE layout_profiles SET verified = 0 WHERE fingerprint = ?').run(fingerprint);
      db.prepare(`INSERT INTO layout_profiles (fingerprint, profile_json, verified, bank_hint, created_at, updated_at)
        VALUES (?,?,?,?,?,?)
        ON CONFLICT(fingerprint) DO UPDATE SET
          profile_json = CASE WHEN layout_profiles.verified = 1 THEN layout_profiles.profile_json ELSE excluded.profile_json END,
          verified = MAX(layout_profiles.verified, excluded.verified),
          bank_hint = COALESCE(layout_profiles.bank_hint, excluded.bank_hint),
          updated_at = excluded.updated_at`)
        .run(fingerprint, JSON.stringify(profile), verified ? 1 : 0, bankHint, t, t);
    },

    // ── imports ─────────────────────────────────────────────────────────────
    committedByHash: (fileHash) =>
      db.prepare("SELECT id FROM imports WHERE file_hash = ? AND status = 'committed'").get(fileHash) ?? null,
    createImport(v) {
      const r = db.prepare(`INSERT INTO imports (account_id, file_hash, file_name, layout_fingerprint, status, rows,
          rows_duplicate, error, error_code, report_json, staged_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(v.account_id, v.file_hash, v.file_name ?? null, v.layout_fingerprint ?? null, v.status, v.rows ?? 0,
          v.rows_duplicate ?? 0, v.error ?? null, v.error_code ?? null, JSON.stringify(v.report ?? null),
          v.staged ? JSON.stringify(v.staged) : null, now());
      return Number(r.lastInsertRowid);
    },
    getImport(id) {
      const r = db.prepare(`SELECT i.*, a.nickname AS account_nickname, a.type AS account_type FROM imports i
        JOIN accounts a ON a.id = i.account_id WHERE i.id = ?`).get(id);
      if (!r) return null;
      const { report_json, staged_json, ...rest } = r;
      return { ...rest, report: parse(report_json), staged: parse(staged_json) };
    },
    listImports: () => db.prepare(`SELECT i.id, i.account_id, a.nickname AS account_nickname, i.file_name, i.status,
        i.rows, i.rows_added, i.rows_duplicate, i.error, i.error_code, i.override_note, i.created_at, i.committed_at,
        json_extract(i.report_json, '$.reconcile.method') AS reconcile_method,
        json_extract(i.report_json, '$.reconcile.ok') AS reconcile_ok,
        json_array_length(i.report_json, '$.reconcile.failing') AS failing_rows,
        json_extract(i.report_json, '$.profile_source') AS profile_source, i.undone_at
      FROM imports i JOIN accounts a ON a.id = i.account_id ORDER BY i.id DESC LIMIT 200`).all()
      .map((r) => ({ ...r, reconcile_ok: r.reconcile_ok === null ? null : !!r.reconcile_ok })),
    finishImport(id, { status, rowsAdded = 0, rowsDuplicate = 0, report, note = null }) {
      db.prepare(`UPDATE imports SET status = ?, rows_added = ?, rows_duplicate = ?, report_json = ?, override_note = ?,
          staged_json = NULL, committed_at = CASE WHEN ? = 'committed' THEN ? ELSE committed_at END WHERE id = ?`)
        .run(status, rowsAdded, rowsDuplicate, JSON.stringify(report), note, status, now(), id);
    },

    /** Remove an import's transactions (labels cascade; partner legs' transfer links clear) and mark it undone. */
    undoImport(id, note) {
      const removed = db.prepare('DELETE FROM transactions WHERE import_id = ?').run(id).changes;
      db.prepare(`UPDATE imports SET status = 'discarded', undone_at = ?, undo_note = ? WHERE id = ?`).run(now(), note, id);
      return Number(removed);
    },

    // ── transactions ────────────────────────────────────────────────────────
    existingHashes(hashes) {
      const found = new Set();
      const q = db.prepare('SELECT txn_hash FROM transactions WHERE txn_hash = ?');
      for (const h of hashes) if (q.get(h)) found.add(h);
      return found;
    },
    /** Insert staged rows; rows whose hash is already present are skipped. Returns the number added. */
    insertTransactions(accountId, importId, rows) {
      const ins = db.prepare(`INSERT INTO transactions (account_id, import_id, date, time, amount_paise, balance_paise,
          narration, channel, counterparty, upi_handle, ref, source_line, txn_hash, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(txn_hash) DO NOTHING`);
      const t = now();
      let added = 0;
      for (const r of rows) {
        added += Number(ins.run(accountId, importId, r.date, r.time ?? null, r.amount_paise, r.balance_paise ?? null,
          r.narration, r.channel, r.counterparty, r.upi_handle, r.ref, r.line ?? null, r.txn_hash, t).changes);
      }
      return added;
    },
    /** Rows not yet paired with another leg, in a date window: the candidates for transfer detection. */
    transferCandidates(from, to) {
      return db.prepare(`SELECT id, account_id, date, amount_paise, narration, ref FROM transactions
        WHERE transfer_txn_id IS NULL AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days') ORDER BY date, id`)
        .all(from, to);
    },
    markTransfers({ pairs, singles }) {
      const pair = db.prepare('UPDATE transactions SET is_transfer = 1, transfer_txn_id = ? WHERE id = ?');
      for (const [a, b] of pairs) { pair.run(b, a); pair.run(a, b); }
      const single = db.prepare('UPDATE transactions SET is_transfer = 1 WHERE id = ?');
      for (const id of singles) single.run(id);
    },
  };
}
