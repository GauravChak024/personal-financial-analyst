// npm run seed:synthetic → data/synthetic/app.db: the synthetic statements (evals/synthetic, seed 7) imported through
// the real pipeline (the Python worker's /extract, layout inference by the local LLM, the reconciliation gate,
// dedupe, transfer detection), then every transaction's category set from truth.jsonl. This is the database the
// chat evals ask questions of: run a second Node on it with
//   PFA_DATA_DIR=data/synthetic PFA_PORT=8710 node server/src/main.js
// Synthetic data only. It never touches data/app.db: the target must be a folder other than data/.
// Options: --out <dir> (default data/synthetic, or PFA_DATA_DIR); --if-missing does nothing when it was built before.
// Needs the worker (:8701, or PFA_WORKER_URL) and the LLM (:8090).
import { existsSync, readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createWorkerClient, workerBaseUrl } from '../src/worker/client.js';
import { ROOT, loadConfig } from '../src/config.js';
import { openDb, tx } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { createProvidersRepo, seedDefaults } from '../src/providers/repo.js';
import { createAccountsRepo } from '../src/import/accounts.js';
import { createImportPipeline } from '../src/import/pipeline.js';

const SEED_DIR = join(ROOT, 'evals', 'synthetic', 'out', 'seed7');
const STATEMENTS = join(SEED_DIR, 'statements');
// File name prefix → account key in accounts.json / truth.jsonl (longest prefix first).
const FILE_ACCOUNT = [['hdfc_cc', 'hdfc_cc'], ['hdfc_savings', 'hdfc'], ['sbi', 'sbi'], ['canara', 'canara']];

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const normalise = (s) => String(s ?? '').toUpperCase().replace(/\s+/g, '');
const log = (...a) => console.log(...a);

function targetDir() {
  const out = resolve(ROOT, arg('--out') ?? process.env.PFA_DATA_DIR ?? join('data', 'synthetic'));
  if (out === resolve(ROOT, 'data') || out === resolve(ROOT)) throw new Error(`refusing to write to ${out}: that is where your real data lives`);
  return out;
}

function checkSynthetic() {
  if (existsSync(join(SEED_DIR, 'truth.jsonl')) && existsSync(STATEMENTS)) return;
  throw new Error('no made-up statements yet: run tools/demo.py, which writes them first (or python -m evals.synthetic.generate)');
}

/** A fresh, empty database in the target folder (only app.db and uploads/ are removed). */
function freshDb(out) {
  mkdirSync(out, { recursive: true });
  for (const f of ['app.db', 'app.db-wal', 'app.db-shm']) rmSync(join(out, f), { force: true });
  rmSync(join(out, 'uploads'), { recursive: true, force: true });
  return openDb(join(out, 'app.db'));
}

const accountKeyOf = (file) => FILE_ACCOUNT.find(([prefix]) => file.startsWith(prefix))?.[1] ?? null;

/** Card exports have no running balance: commit them with the statement totals, as you would type them in. */
function totalsFor(truthRows) {
  return {
    debits_paise: truthRows.filter((t) => t.amount_paise < 0).reduce((s, t) => s - t.amount_paise, 0),
    credits_paise: truthRows.filter((t) => t.amount_paise > 0).reduce((s, t) => s + t.amount_paise, 0),
  };
}

/** Set every transaction's category from the ground truth (matched on account, date, amount and narration). */
function categoriseFromTruth(db, truth, accountIds) {
  const byKey = new Map();
  for (const t of truth) {
    const k = `${accountIds[t.account]}|${t.when.slice(0, 10)}|${t.amount_paise}|${normalise(t.narration)}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)).push(t);
  }
  const catId = new Map(db.prepare('SELECT id, name FROM categories').all().map((c) => [c.name, c.id]));
  const rows = db.prepare('SELECT id, account_id, date, amount_paise, narration FROM transactions').all();
  const set = db.prepare(`UPDATE transactions SET category_id = ?, category_source = 'user', confidence = 1, reason = NULL,
    needs_review = 0, categorised_at = ? WHERE id = ?`);
  const now = new Date().toISOString();
  const out = { matched: 0, unmatched: 0, unknown_categories: new Set() };
  tx(db, () => {
    for (const r of rows) {
      const t = byKey.get(`${r.account_id}|${r.date}|${r.amount_paise}|${normalise(r.narration)}`)?.shift();
      if (!t) { out.unmatched++; continue; }
      const id = catId.get(t.category);
      if (!id) { out.unknown_categories.add(t.category); out.unmatched++; continue; }
      set.run(id, now, r.id);
      out.matched++;
    }
  });
  return { ...out, unknown_categories: [...out.unknown_categories] };
}

async function main() {
  const started = Date.now();
  const out = targetDir();
  if (process.argv.includes('--if-missing') && existsSync(join(out, 'seed.json'))) { log(`already built: ${out}`); return; }
  checkSynthetic();
  const cfg = loadConfig();
  const worker = createWorkerClient({ baseUrl: process.env.PFA_WORKER_URL ?? workerBaseUrl(cfg) });
  try { await worker.health(); } catch { throw new Error('the AI worker is not reachable on :8701 (start it with .\\start.ps1)'); }

  const db = freshDb(out);
  const providers = createProvidersRepo(db, memorySecrets());
  seedDefaults(providers, cfg);   // the local LLM reads each new layout once
  const pipeline = createImportPipeline({ db, worker, providers, uploadsDir: join(out, 'uploads') });
  const accountsRepo = createAccountsRepo(db);
  const accountsJson = JSON.parse(readFileSync(join(SEED_DIR, 'accounts.json'), 'utf8'));
  const truth = readFileSync(join(SEED_DIR, 'truth.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  const accountIds = {};
  for (const [key, a] of Object.entries(accountsJson)) {
    const nickname = `${a.bank} ${a.type === 'credit_card' ? 'credit card' : 'savings'}`;
    accountIds[key] = accountsRepo.create({ bank: a.bank, type: a.type, nickname, last4: a.last4 || null }).id;
  }

  const imports = [];
  for (const file of readdirSync(STATEMENTS).filter((f) => /\.(csv|xlsx?|pdf)$/i.test(f)).sort()) {
    const key = accountKeyOf(file);
    if (!key) { log(`skip ${file}: no account for it`); continue; }
    const t0 = Date.now();
    let imp = await pipeline.upload({ accountId: accountIds[key], fileName: file, bytes: readFileSync(join(STATEMENTS, file)) });
    if (imp.status === 'needs_review' && imp.report?.reconcile?.method === 'none') {
      imp = pipeline.commit(imp.id, { statement_totals: totalsFor(truth.filter((t) => t.account === key)) });
    }
    const line = { file, account: key, status: imp.status, rows: imp.rows, added: imp.rows_added, duplicate: imp.rows_duplicate,
      profile: imp.report?.profile_source ?? null, gate: imp.report?.reconcile?.method ?? null, ms: Date.now() - t0 };
    imports.push(line);
    log(`${file}: ${line.status}, ${line.added} added, ${line.duplicate} duplicate, layout ${line.profile}, ${line.ms} ms`);
    if (imp.status !== 'committed') throw new Error(`${file} did not commit (${imp.error ?? imp.report?.reconcile?.hint ?? imp.status})`);
  }

  const cats = categoriseFromTruth(db, truth, accountIds);
  const totals = db.prepare('SELECT COUNT(*) AS n, MIN(date) AS first, MAX(date) AS last, SUM(is_transfer) AS transfers FROM transactions').get();
  const summary = { built_at: new Date().toISOString(), db: join(out, 'app.db'), seed: 'seed7', imports,
    transactions: totals.n, first_date: totals.first, last_date: totals.last, transfers: totals.transfers,
    truth_rows: truth.length, categories: cats, ms: Date.now() - started };
  writeFileSync(join(out, 'seed.json'), `${JSON.stringify(summary, null, 2)}\n`);
  db.close();
  log(`\n${totals.n} transactions (${totals.first} … ${totals.last}), ${cats.matched} categorised from truth, ` +
    `${cats.unmatched} unmatched; ${(summary.ms / 1000).toFixed(1)} s. Summary: ${join(out, 'seed.json')}`);
}

main().catch((e) => { console.error(`seed:synthetic failed: ${e.message}`); process.exit(1); });
