// SQL for imported investment documents, fund transactions, lots, holdings and Form 16s.
import { sha256 } from '../lib/hash.js';

const now = () => new Date().toISOString();
const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const parse = (s) => (s ? JSON.parse(s) : null);

/** One hash per MF transaction; identical rows within one statement keep apart by their occurrence index. */
function mfTxnHashes(txns) {
  const seen = new Map();
  return txns.map((t) => {
    const key = [t.folio, t.isin ?? t.scheme, t.date, t.type, t.units ?? '', t.amount_paise ?? ''].join('|');
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return sha256(`${key}|${n}`);
  });
}

const LOT_COLS = ['source', 'import_id', 'asset_class', 'isin', 'name', 'folio', 'buy_date', 'sell_date', 'tax_year',
  'units', 'cost_paise', 'proceeds_paise', 'fmv_2018_paise', 'expenses_paise'];

export function createInvestRepo(db) {
  return {
    // ── imports ─────────────────────────────────────────────────────────────
    activeByHash: (hash) => db.prepare("SELECT id, status FROM investment_imports WHERE file_hash = ? AND status <> 'failed'").get(hash) ?? null,
    createImport(v) {
      return Number(db.prepare(`INSERT INTO investment_imports (kind, file_hash, file_name, status, totals_json, checks_json,
          meta_json, error, error_code, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(v.kind, v.file_hash, v.file_name ?? null, v.status, json(v.totals), json(v.checks), json(v.meta),
          v.error ?? null, v.error_code ?? null, now()).lastInsertRowid);
    },
    getImport(id) {
      const r = db.prepare('SELECT * FROM investment_imports WHERE id = ?').get(id);
      if (!r) return null;
      const { totals_json, checks_json, meta_json, ...rest } = r;
      return { ...rest, totals: parse(totals_json), checks: parse(checks_json), meta: parse(meta_json) };
    },
    listImports: () => db.prepare(`SELECT i.id, i.kind, i.file_name, i.status, i.totals_json, i.checks_json, i.review_note,
        i.error, i.error_code, i.created_at,
        (SELECT COUNT(*) FROM mf_transactions m WHERE m.import_id = i.id) AS mf_transactions,
        (SELECT COUNT(*) FROM cg_lots l WHERE l.import_id = i.id) AS lots,
        (SELECT COUNT(*) FROM tax_docs d WHERE d.import_id = i.id) AS tax_docs
      FROM investment_imports i ORDER BY i.id DESC LIMIT 200`).all()
      .map(({ totals_json, checks_json, ...r }) => ({ ...r, totals: parse(totals_json), checks: parse(checks_json) })),
    setStatus: (id, status, checks) => db.prepare('UPDATE investment_imports SET status = ?, checks_json = ? WHERE id = ?')
      .run(status, json(checks), id),
    accept: (id, note) => db.prepare("UPDATE investment_imports SET status = 'committed', review_note = ? WHERE id = ?").run(note, id),
    removeImport: (id) => db.prepare('DELETE FROM investment_imports WHERE id = ?').run(id).changes > 0,
    /** The layout profile of the latest broker P&L import (the worker reuses it when the header matches). */
    lastPnlProfile() {
      const r = db.prepare(`SELECT meta_json FROM investment_imports WHERE kind = 'broker_pnl' AND status = 'committed'
        ORDER BY id DESC LIMIT 1`).get();
      return parse(r?.meta_json)?.profile ?? null;
    },

    // ── mutual-fund transactions and holdings ───────────────────────────────
    /** Insert transactions; rows already stored (same hash) are skipped. Returns the number added. */
    insertMfTransactions(importId, rows) {
      const ins = db.prepare(`INSERT INTO mf_transactions (import_id, folio, amc, scheme, isin, amfi_code, asset_class,
          asset_class_source, date, type, units, nav, amount_paise, nav_2018_01_31, txn_hash, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(txn_hash) DO NOTHING`);
      const hashes = mfTxnHashes(rows), t = now();
      let added = 0;
      rows.forEach((r, i) => {
        added += Number(ins.run(importId, r.folio, r.amc ?? null, r.scheme, r.isin ?? null, r.amfi_code ?? null, r.asset_class,
          r.asset_class_source ?? null, r.date, r.type, r.units ?? null, r.nav ?? null, r.amount_paise ?? null,
          r.nav_2018_01_31 ?? null, hashes[i], t).changes);
      });
      return added;
    },
    committedMfTransactions: () => db.prepare(`SELECT m.* FROM mf_transactions m JOIN investment_imports i ON i.id = m.import_id
      WHERE i.status = 'committed' ORDER BY m.date, m.id`).all(),
    insertHoldings(importId, rows, asOf) {
      const ins = db.prepare(`INSERT INTO holdings (import_id, folio, amc, scheme, isin, asset_class, units, valuation_paise, as_of)
        VALUES (?,?,?,?,?,?,?,?,?)`);
      for (const h of rows) ins.run(importId, h.folio, h.amc ?? null, h.scheme, h.isin ?? null, h.asset_class ?? null, h.units, h.valuation_paise ?? null, asOf);
    },
    /** Open FIFO cost per folio + scheme onto every holdings row (NULL where FIFO has no open lot). */
    setHoldingCosts(open) {
      db.prepare('UPDATE holdings SET cost_paise = NULL').run();
      const upd = db.prepare('UPDATE holdings SET cost_paise = ? WHERE folio = ? AND COALESCE(isin, scheme) = ?');
      for (const o of open) upd.run(o.cost_paise, o.folio, o.isin ?? o.scheme);
    },

    // ── capital-gains lots ──────────────────────────────────────────────────
    insertLots(lots) {
      const ins = db.prepare(`INSERT INTO cg_lots (${LOT_COLS.join(', ')}, created_at) VALUES (${LOT_COLS.map(() => '?').join(',')}, ?)`);
      const t = now();
      for (const l of lots) ins.run(...LOT_COLS.map((c) => l[c] ?? (c === 'expenses_paise' ? 0 : null)), t);
    },
    deleteFifoLots: () => db.prepare("DELETE FROM cg_lots WHERE source = 'mf_fifo'").run(),
    allLots: () => db.prepare('SELECT * FROM cg_lots').all(),
    /** Lots that count: MF FIFO lots and lots of committed imports. year: a tax year, or all years. */
    importLots: (importId) => db.prepare('SELECT * FROM cg_lots WHERE import_id = ?').all(importId),
    committedLots: (year = null) => db.prepare(`SELECT l.* FROM cg_lots l LEFT JOIN investment_imports i ON i.id = l.import_id
      WHERE (l.import_id IS NULL OR i.status = 'committed') AND (? IS NULL OR l.tax_year = ?) ORDER BY l.sell_date, l.id`).all(year, year),
    setClassification(id, c) {
      db.prepare(`UPDATE cg_lots SET term = ?, head = ?, section = ?, rate_pct = ?, cost_used_paise = ?, gain_paise = ?,
          classified_with = ?, note = ? WHERE id = ?`)
        .run(c.term ?? null, c.head ?? null, c.section ?? null, c.rate_pct ?? null, c.cost_used_paise ?? null,
          c.gain_paise ?? null, c.classified_with ?? null, c.note ?? null, id);
    },

    // ── tax documents ───────────────────────────────────────────────────────
    insertTaxDoc: (importId, type, taxYear, fields, checks) => db.prepare(`INSERT INTO tax_docs (import_id, type, tax_year,
        fields_json, checks_json, created_at) VALUES (?,?,?,?,?,?)`).run(importId, type, taxYear, json(fields), json(checks), now()),
    /** Committed tax documents of a year, with their import id. */
    taxDocs: (year) => db.prepare(`SELECT d.* FROM tax_docs d JOIN investment_imports i ON i.id = d.import_id
      WHERE i.status = 'committed' AND d.tax_year = ? ORDER BY d.id`).all(year)
      .map(({ fields_json, checks_json, ...r }) => ({ ...r, fields: parse(fields_json), checks: parse(checks_json) })),
    pendingTaxDocs: (year) => db.prepare(`SELECT d.id, d.import_id FROM tax_docs d JOIN investment_imports i ON i.id = d.import_id
      WHERE i.status = 'needs_review' AND d.tax_year = ?`).all(year),
  };
}
