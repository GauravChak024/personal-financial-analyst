// Imports CAS statements, broker tax reports and Form 16s. A document that fails its checks waits for the user.
import { mkdirSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { taxYearOf } from '../lib/dates.js';
import { ConflictError, ValidationError, WorkerError } from '../lib/errors.js';
import { modelFor } from '../providers/targets.js';
import { tx } from '../db/index.js';
import { fileHash } from '../import/dedupe.js';
import { checkStatementTotals } from '../tax/gains/index.js';
import { createGainsLedger } from './ledger.js';
import { createInvestRepo } from './repo.js';
import { casShape, checkShape, form16Shape, pnlShape } from './shapes.js';

export const KINDS = ['cas', 'broker_pnl', 'form16'];
const EXTENSIONS = { cas: ['pdf'], form16: ['pdf'], broker_pnl: ['xlsx', 'xls', 'csv', 'pdf'] };
const NEEDS_USER = new Set(['password_protected']);   // not recorded: the user uploads an open copy

/** Guess the kind from the file name: CAS names, Form 16 names, spreadsheets = broker P&L. null = ask the user. */
function detectKind(fileName) {
  const name = String(fileName ?? '').toLowerCase();
  if (/form[\s_-]*16/.test(name)) return 'form16';
  if (/\bcas\b|cams|kfin|nsdl|cdsl|consolidated/.test(name.replace(/[_.-]/g, ' '))) return 'cas';
  if (/\.(xlsx|xls|csv)$/.test(name)) return 'broker_pnl';
  return null;
}

const statusOf = (checks) => ((checks ?? []).every((c) => c.ok !== false) ? 'committed' : 'needs_review');

export function createInvestmentsService({ db, worker, providers, rules, uploadsDir }) {
  const repo = createInvestRepo(db);
  const ledger = createGainsLedger({ repo, rules });

  function saveUpload(hash, ext, bytes) {
    mkdirSync(uploadsDir, { recursive: true });
    const path = join(uploadsDir, `invest-${hash}.${ext}`);
    writeFileSync(path, bytes);
    return path;
  }

  function storeCas(base, d) {
    const checks = d.checks ?? [];
    const id = repo.createImport({ ...base, status: statusOf(checks), totals: d.totals ?? null, checks,
      meta: { statement_period: d.statement_period ?? null, source: d.source ?? null, cas_type: d.cas_type ?? null, warnings: d.warnings ?? [] } });
    const txns = [], holdings = [];
    for (const f of d.folios) {
      for (const s of f.schemes) {
        const scheme = { folio: f.folio, amc: f.amc ?? null, scheme: s.name, isin: s.isin ?? null, amfi_code: s.amfi_code ?? null,
          asset_class: s.asset_class, asset_class_source: s.asset_class_source ?? null, nav_2018_01_31: s.nav_2018_01_31 ?? null };
        for (const t of s.transactions) txns.push({ ...scheme, ...t });
        if (s.close_units) holdings.push({ ...scheme, units: s.close_units, valuation_paise: s.valuation_paise ?? null });
      }
    }
    for (const e of d.equities ?? []) {
      holdings.push({ folio: 'demat', scheme: e.name, isin: e.isin ?? null, asset_class: 'listed_equity', units: e.units, valuation_paise: e.value_paise ?? null });
    }
    const added = repo.insertMfTransactions(id, txns);
    repo.insertHoldings(id, holdings, d.statement_period?.to ?? new Date().toISOString().slice(0, 10));
    const warnings = ledger.rebuildFifo();
    ledger.reclassify();
    return { id, transactions: txns.length, transactions_added: added, holdings: holdings.length, fifo_warnings: warnings };
  }

  function storePnl(base, d) {
    const id = repo.createImport({ ...base, status: 'needs_review', totals: d.totals ?? null, checks: d.checks ?? [],
      meta: { profile: d.profile ?? null, warnings: d.warnings ?? [], notes: d.notes ?? [] } });
    repo.insertLots(d.lots.map((l) => ({ ...l, source: 'broker_pnl', import_id: id, tax_year: taxYearOf(l.sell_date) })));
    ledger.reclassify();
    const lots = repo.importLots(id);
    const unclassified = lots.filter((l) => l.gain_paise === null);
    const engine = unclassified.length ? [{ name: 'engine totals vs statement', ok: true,
      detail: `${unclassified.length} lots not classified yet (approve the rules pack for their year); checked on accept` }]
      : checkStatementTotals(lots, d.totals).map((c) => ({ ...c, name: `engine ${c.name}` }));
    const checks = [...(d.checks ?? []), ...engine];
    repo.setStatus(id, statusOf(checks), checks);
    return { id, lots: lots.length };
  }

  function storeForm16(base, d) {
    const id = repo.createImport({ ...base, status: d.needs_review ? 'needs_review' : statusOf(d.checks), checks: d.checks,
      totals: { tds_total_paise: d.part_a?.tds_total_paise ?? null, gross_salary_paise: d.part_b?.gross_salary_paise ?? null } });
    repo.insertTaxDoc(id, 'form16', d.tax_year, { employer: d.employer ?? null, part_a: d.part_a ?? null, part_b: d.part_b ?? null,
      regime: d.regime ?? 'unknown' }, d.checks);
    return { id, tax_year: d.tax_year };
  }

  const READERS = {
    cas: async (path) => checkShape(casShape, await worker.extractCas({ path }), 'CAS'),
    broker_pnl: async (path) => checkShape(pnlShape, await worker.extractTaxPnl({ path, llm: modelFor(providers, 'categorisation', { rows: true }).llm, profile: repo.lastPnlProfile() }), 'tax P&L'),
    form16: async (path) => checkShape(form16Shape, await worker.extractForm16({ path, llm: modelFor(providers, 'categorisation', { rows: true }).llm }), 'Form 16'),
  };
  const STORE = { cas: storeCas, broker_pnl: storePnl, form16: storeForm16 };

  async function upload({ kind, fileName, bytes }) {
    const k = kind || detectKind(fileName);
    if (!k) throw new ValidationError('kind: say which document this is (cas, broker_pnl or form16)');
    if (!KINDS.includes(k)) throw new ValidationError(`kind: one of ${KINDS.join(', ')}`);
    const ext = extname(fileName ?? '').slice(1).toLowerCase();
    if (!EXTENSIONS[k].includes(ext)) throw new ValidationError(`file: a ${k} must be ${EXTENSIONS[k].join(' / ').toUpperCase()}`);
    if (!bytes?.length) throw new ValidationError('file: empty');

    const hash = fileHash(bytes);
    const existing = repo.activeByHash(hash);
    if (existing) throw new ConflictError('this file is already imported', { code: 'already_imported', import_id: existing.id });
    const path = saveUpload(hash, ext, bytes);
    const base = { kind: k, file_hash: hash, file_name: String(fileName).slice(0, 200) };

    let data;
    try {
      data = await READERS[k](path);
    } catch (e) {
      const recordable = (e instanceof WorkerError && !NEEDS_USER.has(e.code)) || e.code === 'bad_worker_output';
      if (!recordable) throw e;
      const id = repo.createImport({ ...base, status: 'failed', error: e.message, error_code: e.code });
      return { import: repo.getImport(id) };
    }
    const out = tx(db, () => STORE[k](base, data));
    return { ...out, import: repo.getImport(out.id) };
  }

  function accept(id, note) {
    const imp = repo.getImport(id);
    if (!imp) return null;
    if (imp.status !== 'needs_review') throw new ValidationError(`import ${id} is ${imp.status}, not waiting for review`);
    if (typeof note !== 'string' || note.trim().length < 3) throw new ValidationError('note: say why the checks can be ignored');
    tx(db, () => {
      repo.accept(id, note.trim().slice(0, 500));
      if (imp.kind === 'cas') ledger.rebuildFifo();
      ledger.reclassify();
    });
    return repo.getImport(id);
  }

  function remove(id) {
    const imp = repo.getImport(id);
    if (!imp) return false;
    tx(db, () => {
      repo.removeImport(id);
      if (imp.kind === 'cas') ledger.rebuildFifo();
    });
    return true;
  }

  return {
    upload, accept, remove,
    list: () => repo.listImports(),
    get: (id) => repo.getImport(id),
    capitalGains: (year) => ledger.year(year),
    reclassify: () => tx(db, () => ledger.reclassify()),
    repo,
  };
}
