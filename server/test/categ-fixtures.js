// Test helpers: a fake categoriser worker.
import { truth } from './import-fixtures.js';

export function fakeCategoriser({ minLabels = 200 } = {}) {
  const truthBy = new Map(truth().map((t) => [`${t.when.slice(0, 10)}|${t.amount_paise}|${t.narration}`, t.category]));
  const calls = { categorize: [], train: [] };
  let active = null, versions = 0;
  return {
    calls,
    failCategorize: null,
    async categorize({ transactions, categories, llm, use_llm }) {
      calls.categorize.push({ n: transactions.length, use_llm, llm, categories: categories.length });
      if (this.failCategorize) throw this.failCategorize;
      const byName = new Map(categories.map((c) => [c.name, c.id]));
      const results = transactions.map((t) => {
        const name = truthBy.get(`${t.date}|${t.amount_paise}|${t.narration}`);
        const id = byName.get(name) ?? byName.get('Uncategorised');
        const conf = /AMAZON/.test(t.narration) ? 0.5 : 0.9;
        if (active) return { id: t.id, category_id: id, confidence: conf + 0.05, source: 'model', reason: null, examples: [] };
        if (!use_llm) return { id: t.id, category_id: null, confidence: null, source: null, reason: null, examples: [] };
        return { id: t.id, category_id: id, confidence: conf, source: 'llm', reason: `looks like ${name}`, examples: [] };
      });
      const llmError = this.llmError ?? null;
      return { results: llmError ? results.map((r) => ({ ...r, category_id: null, confidence: null, source: null })) : results, model_version: active,
        llm: use_llm && !active ? { model: 'fake', calls: 1, prompt_tokens: 10, completion_tokens: 5, ms: 1, ...(llmError ? { error: llmError } : {}) } : null };
    },
    async train({ labels, categories }) {
      calls.train.push({ labels: labels.length, categories: categories.length, shape: Object.keys(labels[0] ?? {}).sort() });
      if (labels.length < minLabels) {
        return { examples_indexed: labels.length, candidate: null, active: active ? { version: active, metrics: { macro_f1: 0.8 } } : null,
          promoted: false, reason: `${minLabels - labels.length} more labels needed` };
      }
      const version = `v${++versions}`;
      const metrics = { accuracy: 0.95, macro_f1: 0.9, n_train: labels.length - 20, n_test: 20, test_month: '2026-03', per_category: {} };
      active = version;
      return { examples_indexed: labels.length, candidate: { version, metrics }, active: { version, metrics }, promoted: true,
        reason: 'macro-F1 0.90 > none' };
    },
  };
}
