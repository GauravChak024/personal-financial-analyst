// SQL for rules, labels, trained models and the category columns of transactions.
import { describeRule } from './rules.js';

const now = () => new Date().toISOString();
const RULE_COLS = ['category_id', 'priority', 'narration_contains', 'counterparty', 'upi_handle', 'channel', 'account_id',
  'direction', 'min_amount_paise', 'max_amount_paise', 'origin', 'enabled'];

/** The columns the cascade and the worker need, for one transaction. */
const TXN = `t.id, t.account_id, t.date, t.narration, t.amount_paise, t.channel, t.counterparty, t.upi_handle,
  t.is_transfer, t.category_id, t.category_source, t.confidence, t.reason, t.rule_id, t.needs_review, a.type AS account_type`;

export function createCategoriseRepo(db) {
  const getRule = (id) => db.prepare('SELECT * FROM rules WHERE id = ?').get(id) ?? null;

  return {
    // ── rules ────────────────────────────────────────────────────────────────
    getRule,
    rules: () => db.prepare('SELECT * FROM rules ORDER BY priority, id').all(),
    listRules: () => db.prepare(`SELECT r.*, c.name AS category_name,
        (SELECT COUNT(*) FROM transactions t WHERE t.rule_id = r.id) AS hits
      FROM rules r JOIN categories c ON c.id = r.category_id ORDER BY r.priority, r.id`).all()
      .map((r) => ({ ...r, describe: describeRule(r) })),
    createRule(v) {
      const t = now();
      const cols = RULE_COLS.filter((k) => v[k] !== undefined);
      const r = db.prepare(`INSERT INTO rules (${cols.join(', ')}, created_at, updated_at) VALUES (${cols.map(() => '?').join(', ')}, ?, ?)`)
        .run(...cols.map((k) => v[k]), t, t);
      return getRule(Number(r.lastInsertRowid));
    },
    updateRule(id, v) {
      const cols = RULE_COLS.filter((k) => v[k] !== undefined);
      if (cols.length) {
        db.prepare(`UPDATE rules SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
          .run(...cols.map((k) => v[k]), now(), id);
      }
      return getRule(id);
    },
    deleteRule: (id) => db.prepare('DELETE FROM rules WHERE id = ?').run(id).changes > 0,

    // ── transactions to categorise ───────────────────────────────────────────
    /** Rows not categorised yet (or, with redo, also unconfirmed model/LLM suggestions), optionally one import / ids. */
    pending({ importId = null, ids = null, redo = false } = {}) {
      const where = [`t.is_transfer = 0`, redo
        ? `(t.category_source IS NULL OR (t.category_source IN ('model','llm') AND t.needs_review = 1))`
        : `t.category_source IS NULL`];
      const args = [];
      if (importId) { where.push('t.import_id = ?'); args.push(importId); }
      if (ids) { where.push(`t.id IN (${ids.map(() => '?').join(',') || 'NULL'})`); args.push(...ids); }
      return db.prepare(`SELECT ${TXN} FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE ${where.join(' AND ')} ORDER BY t.date, t.id`).all(...args);
    },
    /** Transfer rows the user hasn't fixed, with the account type of their matched leg (stage 0). */
    transferRows: () => db.prepare(`SELECT ${TXN}, pa.type AS pair_account_type FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN transactions p ON p.id = t.transfer_txn_id LEFT JOIN accounts pa ON pa.id = p.account_id
      WHERE t.is_transfer = 1 AND COALESCE(t.category_source, '') <> 'user'`).all(),
    /** Rows a rule may (re)categorise: not fixed by you, not transfers. */
    ruleCandidates: () => db.prepare(`SELECT ${TXN} FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE t.is_transfer = 0 AND COALESCE(t.category_source, '') <> 'user'`).all(),
    byIds(ids) {
      if (!ids.length) return [];
      return db.prepare(`SELECT ${TXN} FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE t.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    },

    /** Write one decision: { id, category_id, source, confidence, reason, rule_id, model_version, needs_review }. */
    setCategory(d) {
      db.prepare(`UPDATE transactions SET category_id = ?, category_source = ?, confidence = ?, reason = ?, rule_id = ?,
          model_version = ?, needs_review = ?, categorised_at = ? WHERE id = ?`)
        .run(d.category_id ?? null, d.source ?? null, d.confidence ?? null, d.reason ?? null, d.rule_id ?? null,
          d.model_version ?? null, d.needs_review ? 1 : 0, d.category_id ? now() : null, d.id);
    },
    /** Rows a deleted/changed rule had categorised go back to uncategorised; returns their ids. */
    releaseRule(ruleId) {
      const ids = db.prepare('SELECT id FROM transactions WHERE rule_id = ? AND category_source = \'rule\'').all(ruleId).map((r) => r.id);
      db.prepare(`UPDATE transactions SET category_id = NULL, category_source = NULL, confidence = NULL, reason = NULL,
        rule_id = NULL, needs_review = 0, categorised_at = NULL WHERE rule_id = ? AND category_source = 'rule'`).run(ruleId);
      return ids;
    },

    // ── labels ───────────────────────────────────────────────────────────────
    upsertLabel(transactionId, categoryId) {
      db.prepare(`INSERT INTO labels (transaction_id, category_id, labelled_at) VALUES (?,?,?)
        ON CONFLICT(transaction_id) DO UPDATE SET category_id = excluded.category_id, labelled_at = excluded.labelled_at`)
        .run(transactionId, categoryId, now());
    },
    labelCount: () => db.prepare('SELECT COUNT(*) AS n FROM labels').get().n,

    // ── your names (owner.js) ────────────────────────────────────────────────
    ownerNames() {
      const row = db.prepare("SELECT value_json FROM app_settings WHERE key = 'owner_names'").get();
      return row ? JSON.parse(row.value_json) : [];
    },
    setOwnerNames(names) {
      db.prepare(`INSERT INTO app_settings (key, value_json, updated_at) VALUES ('owner_names', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`).run(JSON.stringify(names), now());
    },
    systemCategoryId: (key) => db.prepare('SELECT id FROM categories WHERE system_key = ?').get(key)?.id ?? null,
    /** Every label in the contract's transaction shape, oldest first. */
    labelsForTraining: () => db.prepare(`SELECT t.id, t.date, t.narration, t.amount_paise, t.channel, t.counterparty,
        t.upi_handle, a.type AS account_type, l.category_id, l.labelled_at
      FROM labels l JOIN transactions t ON t.id = l.transaction_id JOIN accounts a ON a.id = t.account_id
      ORDER BY l.labelled_at, t.id`).all(),

    // ── categoriser versions ─────────────────────────────────────────────────
    /** Store a /train response: the candidate (if any) and which version is active. */
    saveTrainResult(res, nLabels) {
      const t = now();
      const upsert = db.prepare(`INSERT INTO cat_models (version, metrics_json, active, promoted, reason, n_labels, created_at)
        VALUES (?,?,0,?,?,?,?) ON CONFLICT(version) DO UPDATE SET metrics_json = COALESCE(excluded.metrics_json, cat_models.metrics_json)`);
      if (res.candidate?.version) {
        upsert.run(res.candidate.version, JSON.stringify(res.candidate.metrics ?? null), res.promoted ? 1 : 0, res.reason ?? null, nLabels, t);
      }
      if (res.active?.version) {
        upsert.run(res.active.version, JSON.stringify(res.active.metrics ?? null), 0, null, null, t);
        db.prepare('UPDATE cat_models SET active = (version = ?)').run(res.active.version);
      }
    },
    models: () => db.prepare('SELECT * FROM cat_models ORDER BY created_at DESC, version DESC').all()
      .map(({ metrics_json, ...m }) => ({ ...m, active: !!m.active, promoted: !!m.promoted, metrics: metrics_json ? JSON.parse(metrics_json) : null })),
  };
}
