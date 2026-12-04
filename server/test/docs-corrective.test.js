// Corrective retrieval for search_docs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correctiveSearch } from '../src/docs/corrective.js';

function fakeSearch(answers) {
  const calls = [];
  const fn = async (args, opts) => {
    calls.push({ args, opts });
    const key = opts.rewrite ? 'rewrite' : args.collections?.includes('tax-rules') && calls.length > 1 ? 'widen' : 'first';
    return structuredClone(answers[key] ?? { found: false, best_score: 0.1, threshold: 0.35, results: [], note: 'Not found in your documents.' });
  };
  fn.calls = calls;
  return fn;
}
const HIT = { found: true, best_score: 0.8, threshold: 0.35, results: [{ title: 'FAQ', text: 'x' }] };

test('strong evidence: one search, nothing else', async () => {
  const s = fakeSearch({ first: HIT });
  const out = await correctiveSearch(s)({ query: 'rebate' });
  assert.equal(out.found, true);
  assert.equal(s.calls.length, 1);
  assert.equal(out.corrective, undefined);
});

test('weak, then the rewrite answers it', async () => {
  const s = fakeSearch({ rewrite: { ...HIT, rewritten_query: 'section 87A rebate limit' } });
  const out = await correctiveSearch(s)({ query: 'the tax discount thing' });
  assert.equal(out.found, true);
  assert.deepEqual(out.corrective.steps.map((x) => x.step), ['search', 'rewrite']);
  assert.equal(out.corrective.answered_by, 'rewrite');
  assert.equal(out.corrective.steps[1].query, 'section 87A rebate limit');
});

test('kept to personal papers: widened to the official texts when the rewrite is still weak', async () => {
  const s = fakeSearch({ widen: HIT });
  const out = await correctiveSearch(s)({ query: 'HRA exemption limit', collections: ['personal'] });
  assert.equal(out.found, true);
  assert.equal(out.corrective.answered_by, 'widen');
  assert.deepEqual(s.calls[2].args.collections, ['personal', 'tax-rules', 'web-cache']);
  assert.equal(s.calls[2].opts.publicOnly, false);
});

test('nothing anywhere: not found, every step listed, the add-a-page hint; aggregates-only stays public', async () => {
  const s = fakeSearch({});
  const out = await correctiveSearch(s)({ query: 'car insurance claim', collections: ['personal'] }, { publicOnly: true });
  assert.equal(out.found, false);
  assert.deepEqual(out.results, []);
  assert.deepEqual(out.corrective.steps.map((x) => x.step), ['search', 'rewrite', 'widen']);
  assert.match(out.note, /^Not found in your documents\..*Knowledge page/);
  assert.ok(s.calls.every((c) => c.opts.publicOnly === true));
  const noWiden = fakeSearch({});
  const out2 = await correctiveSearch(noWiden)({ query: 'x' });   // no collection filter: nothing to widen
  assert.deepEqual(out2.corrective.steps.map((x) => x.step), ['search', 'rewrite']);
  const empty = await correctiveSearch(async () => ({ found: false, results: [], note: 'There are no indexed documents to search here yet.' }))({ query: 'x' });
  assert.equal(empty.corrective, undefined, 'no documents: nothing to correct');
  const refused = await correctiveSearch(async () => ({ found: false, results: [], note: 'not shared with this model' }))({ query: 'x', collections: ['personal'] });
  assert.equal(refused.corrective, undefined, 'a search refused for privacy is not widened');
});
