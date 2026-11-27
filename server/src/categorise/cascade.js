// How a transaction gets its category. Each stage passes on what it isn't sure about: transfers, the user's rules and own
// name, the trained model, the LLM, then the review queue. A category the user set is never changed.
import { tx } from '../db/index.js';
import { isCardBillPayment } from '../import/transfers.js';
import { fitsDirection } from './categories.js';
import { ownerMatcher } from './owner.js';
import { compileRules, firstMatch } from './rules.js';

const DEFAULTS = { thresholds: { model: 0.85, llm: 0.7 }, llmReviewUntilLabels: 50, useLlm: true, batchSize: 100,
  runAfterImport: true, trainAfterFixes: true };

/** Config block → settings with defaults filled in. */
export function settingsFrom(cfg) {
  const c = cfg?.categorisation ?? {};
  return { ...DEFAULTS, ...c, thresholds: { ...DEFAULTS.thresholds, ...(c.thresholds ?? {}) } };
}

/**
 * What to store for one answer. Below the threshold, or an LLM answer before the user has made enough fixes, goes to review.
 * A category that wasn't offered, or can't fit the money's direction, counts as no answer.
 */
export function decide(result, { settings, labelCount, allowed, amountPaise = null }) {
  const source = result?.source === 'model' || result?.source === 'llm' ? result.source : null;
  const kind = allowed instanceof Map ? allowed.get(result?.category_id) : null;
  if (!source || !allowed.has(result.category_id) || (amountPaise !== null && !fitsDirection(kind, amountPaise))) {
    return { category_id: null, source: null, confidence: null, reason: null, needs_review: true };
  }
  const confidence = Math.min(1, Math.max(0, Number(result.confidence) || 0));
  const accepted = source === 'model'
    ? confidence >= settings.thresholds.model
    : confidence >= settings.thresholds.llm && labelCount >= settings.llmReviewUntilLabels;
  const reason = typeof result.reason === 'string' ? result.reason.trim().slice(0, 300) || null : null;
  return { category_id: result.category_id, source, confidence, reason, needs_review: !accepted };
}

/** Stage 0: every transfer row gets Transfer or Credit card bill. Returns how many rows changed. */
function stageTransfers(repo, categories) {
  const transfer = categories.bySystemKey('transfer'), cardBill = categories.bySystemKey('card_bill');
  let changed = 0;
  for (const t of repo.transferRows()) {
    const isCard = t.account_type === 'credit_card' || t.pair_account_type === 'credit_card'
      || isCardBillPayment(t, { type: t.account_type });
    const target = isCard ? cardBill : transfer;
    if (t.category_id === target.id && t.category_source === 'rule' && !t.needs_review) continue;
    repo.setCategory({ id: t.id, category_id: target.id, source: 'rule', confidence: 1, needs_review: false,
      reason: isCard ? 'credit-card bill payment (detected at import)' : 'transfer between your own accounts (detected at import)' });
    changed++;
  }
  return changed;
}

/** Stage 1 over the given rows: your rules, then money to or from your own name. Returns the rows neither matched. */
function stageRules(repo, rows) {
  const compiled = compileRules(repo.rules());
  const own = ownerMatcher(repo.ownerNames());
  const transferId = repo.systemCategoryId('transfer');
  const rest = [];
  let matched = 0;
  for (const t of rows) {
    const r = firstMatch(compiled, t);
    if (!r && transferId && own(t)) {
      if (t.category_id !== transferId || t.category_source !== 'rule' || t.rule_id) {
        repo.setCategory({ id: t.id, category_id: transferId, source: 'rule', confidence: 1, needs_review: false,
          reason: 'money to or from your own name (Imports → Categorise → Your name)' });
      }
      matched++;
      continue;
    }
    if (!r) { rest.push(t); continue; }
    if (t.rule_id !== r.id || t.category_id !== r.category_id || t.category_source !== 'rule') {
      repo.setCategory({ id: t.id, category_id: r.category_id, source: 'rule', confidence: 1, rule_id: r.id,
        reason: `rule #${r.id}: ${r.describe}`, needs_review: false });
    }
    matched++;
  }
  return { matched, rest };
}

/** Re-apply every rule to rows the user hasn't fixed. Rows whose rule no longer matches are returned, uncategorised. */
export function reapplyRules(db, repo) {
  return tx(db, () => {
    const { matched, rest } = stageRules(repo, repo.ruleCandidates());
    const released = rest.filter((t) => t.category_source === 'rule');
    for (const t of released) repo.setCategory({ id: t.id });   // back to uncategorised
    return { matched, released: released.map((t) => t.id) };
  });
}

/** Run the cascade for one import, for some ids, or for everything uncategorised. redo: ask again for unconfirmed answers. */
export async function runCascade({ db, repo, categories, worker, gate = null, llm, settings, scope = {} }) {
  const started = Date.now();
  const out = { scope, transfers: 0, rules: 0, model: 0, llm: 0, review: 0, unanswered: 0, model_version: null,
    llm_usage: null, llm_skipped: llm.skipped, llm_error: null, error: null };

  const rest = tx(db, () => {
    out.transfers = stageTransfers(repo, categories);
    const { matched, rest } = stageRules(repo, repo.pending({ importId: scope.importId, ids: scope.ids, redo: scope.redo }));
    out.rules = matched;
    return rest;
  });

  const offered = categories.forWorker();
  const allowed = new Map(offered.map((c) => [c.id, c.kind]));
  for (let i = 0; i < rest.length; i += settings.batchSize) {
    const batch = rest.slice(i, i + settings.batchSize);
    let res = null;
    if (worker && !out.error) {
      const useLlm = !!(settings.useLlm && llm.llm);
      if (useLlm) await gate?.whenIdle();   // a chat goes first
      try {
        res = await worker.categorize({ transactions: batch.map(shape), categories: offered, llm: llm.llm, use_llm: useLlm });
      } catch (e) {
        out.error = `${e.code ?? 'error'}: ${e.message}`;
      }
    } else if (!worker) out.error ??= 'no categoriser worker configured';
    const byId = new Map((res?.results ?? []).map((r) => [r.id, r]));
    const labelCount = repo.labelCount();
    tx(db, () => {
      for (const t of batch) {
        const d = decide(byId.get(t.id), { settings, labelCount, allowed, amountPaise: t.amount_paise });
        repo.setCategory({ id: t.id, ...d, model_version: d.source === 'model' ? res?.model_version ?? null : null });
        if (!d.source) out.unanswered++;
        else if (d.needs_review) out.review++;
        else out[d.source]++;
      }
    });
    if (res?.model_version) out.model_version = res.model_version;
    if (res?.llm) out.llm_usage = addUsage(out.llm_usage, res.llm);
    if (res?.llm?.error) out.llm_error = String(res.llm.error).slice(0, 300);   // the LLM failed: those rows wait unanswered
  }
  out.ms = Date.now() - started;
  return out;
}

/** The contract's transaction shape. */
export const shape = (t) => ({ id: t.id, date: t.date, narration: t.narration, amount_paise: t.amount_paise,
  channel: t.channel, counterparty: t.counterparty, upi_handle: t.upi_handle, account_type: t.account_type });

function addUsage(a, b) {
  if (!a) return { ...b };
  return { model: b.model ?? a.model, calls: (a.calls ?? 0) + (b.calls ?? 0), prompt_tokens: (a.prompt_tokens ?? 0) + (b.prompt_tokens ?? 0),
    completion_tokens: (a.completion_tokens ?? 0) + (b.completion_tokens ?? 0), ms: (a.ms ?? 0) + (b.ms ?? 0) };
}
