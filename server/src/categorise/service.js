// The categoriser: runs the cascade, applies the user's fixes and rules, and retrains after fixes.
import { ValidationError } from '../lib/errors.js';
import { modelOrReason } from '../providers/targets.js';
import { tx } from '../db/index.js';
import { reapplyRules, runCascade, settingsFrom } from './cascade.js';
import { createCategoriesRepo } from './categories.js';
import { createCategoriseRepo } from './repo.js';
import { validateOwnerNames } from './owner.js';
import { validateRule } from './rules.js';
import { createTrainer } from './trainer.js';

const MAX_FIX_IDS = 5000;

export function createCategoriser({ db, cfg, providers, worker = null, gate = null }) {
  const settings = settingsFrom(cfg);
  const repo = createCategoriseRepo(db);
  const categories = createCategoriesRepo(db);
  const client = worker?.categorize ? worker : null;
  const trainer = createTrainer({ repo, categories, worker: client });

  let chain = Promise.resolve(), current = null, lastRun = null;

  /** Queue a cascade run; runs never overlap, so two runs can't categorise the same row twice. */
  function enqueue(scope) {
    const p = chain.then(async () => {
      current = { scope, started_at: new Date().toISOString() };
      try {
        lastRun = { ...(await runCascade({ db, repo, categories, worker: client, gate, llm: modelOrReason(providers, 'categorisation', { rows: true }), settings, scope })),
          finished_at: new Date().toISOString() };
      } catch (e) {
        lastRun = { scope, error: e.message, finished_at: new Date().toISOString() };
        throw e;
      } finally {
        current = null;
      }
      return lastRun;
    });
    chain = p.catch(() => {});
    return p;
  }

  const afterFixes = () => { if (settings.trainAfterFixes && client) trainer.schedule(); };

  function checkCategory(id) {
    const c = categories.get(Number(id));
    if (!c) throw new ValidationError('category_id: unknown category');
    if (categories.isGroup(c.id)) throw new ValidationError(`category_id: "${c.name}" is a group: pick a category in it`);
    return c;
  }

  /** Rules changed: re-apply them all; rows that lost their rule go on through the rest of the cascade. */
  function rulesChanged() {
    const r = reapplyRules(db, repo);
    if (r.released.length) enqueue({ ids: r.released }).catch((e) => console.error('categorise:', e.message));
    return r;
  }

  return {
    settings,
    /** The import hook: categorise a freshly committed import in the background. Never throws. */
    afterImport(importId) {
      if (!settings.runAfterImport) return;
      enqueue({ importId }).catch((e) => console.error('categorise after import:', e.message));
    },
    /** On demand: all uncategorised rows (redo: also unconfirmed suggestions). Resolves with the run summary. */
    run: ({ redo = false } = {}) => enqueue({ redo }),
    /** Start a run without waiting for it (the API returns at once; the page polls status). */
    start({ redo = false } = {}) {
      enqueue({ redo }).catch((e) => console.error('categorise:', e.message));
      return this.status();
    },

    /** The user sets a category on rows. Each is a training label, and can also become a rule. */
    fix({ ids, category_id, rule = null }) {
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FIX_IDS || !ids.every((i) => Number.isInteger(i) && i > 0)) {
        throw new ValidationError(`ids: 1–${MAX_FIX_IDS} transaction ids`);
      }
      const cat = checkCategory(category_id);
      const ruleInput = rule ? validateRule({ ...rule, category_id: cat.id }) : null;
      const rows = repo.byIds(ids);
      if (rows.length !== new Set(ids).size) throw new ValidationError('ids: unknown transaction');
      const out = tx(db, () => {
        for (const t of rows) {
          repo.setCategory({ id: t.id, category_id: cat.id, source: 'user', confidence: 1, reason: null, needs_review: false });
          repo.upsertLabel(t.id, cat.id);
        }
        return { fixed: rows.length, rule: ruleInput ? repo.createRule({ ...ruleInput, origin: 'fix' }) : null };
      });
      if (out.rule) out.rules_matched = rulesChanged().matched;
      afterFixes();
      return out;
    },

    // ── rules ────────────────────────────────────────────────────────────────
    listRules: () => repo.listRules(),
    createRule(input) {
      const v = validateRule(input);
      checkCategory(v.category_id);
      const rule = repo.createRule({ ...v, origin: 'user' });
      return { rule, rules_matched: rulesChanged().matched };
    },
    updateRule(id, input) {
      if (!repo.getRule(id)) return null;
      const v = validateRule(input, { partial: true });
      if (v.category_id) checkCategory(v.category_id);
      const merged = { ...repo.getRule(id), ...v };
      validateRule(merged);   // still a complete rule with a condition
      const rule = tx(db, () => { repo.releaseRule(id); return repo.updateRule(id, v); });
      return { rule, rules_matched: rulesChanged().matched };
    },
    deleteRule(id) {
      if (!repo.getRule(id)) return false;
      tx(db, () => { repo.releaseRule(id); repo.deleteRule(id); });
      rulesChanged();
      return true;
    },

    // ── your names: money to or from them is a transfer ──────────────────────
    ownerNames: () => repo.ownerNames(),
    setOwnerNames(input) {
      const v = validateOwnerNames(input);
      if (v.error) throw new ValidationError(v.error);
      repo.setOwnerNames(v.names);
      return { names: v.names, rules_matched: rulesChanged().matched };
    },

    // ── training and status ──────────────────────────────────────────────────
    async train() {
      if (!client) throw new ValidationError('no categoriser worker is configured');
      await trainer.schedule();
      return trainer.status().last;
    },
    models: () => repo.models(),
    status: () => ({
      running: current, last_run: lastRun, train: trainer.status(), labels: repo.labelCount(),
      active_model: repo.models().find((m) => m.active) ?? null, thresholds: settings.thresholds,
      llm_review_until_labels: settings.llmReviewUntilLabels, worker: !!client,
    }),
    /** Tests: resolves when no run or training is in flight. */
    async idle() { await chain; await trainer.idle(); await chain; },
    categories,
    repo,
  };
}
