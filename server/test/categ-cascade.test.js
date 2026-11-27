// What the cascade stores for each worker answer, at the configured thresholds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, settingsFrom } from '../src/categorise/cascade.js';

const settings = settingsFrom({ categorisation: { thresholds: { model: 0.85 } } });
const allowed = new Set([4, 5]);
const d = (r, labelCount = 100) => decide(r, { settings, labelCount, allowed });

test('config defaults fill in what the block leaves out', () => {
  assert.deepEqual(settings.thresholds, { model: 0.85, llm: 0.7 });
  assert.equal(settings.llmReviewUntilLabels, 50);
});

test('model answers: accepted at ≥ 0.85, otherwise kept as a suggestion for review', () => {
  assert.deepEqual(d({ source: 'model', category_id: 4, confidence: 0.85 }),
    { category_id: 4, source: 'model', confidence: 0.85, reason: null, needs_review: false });
  assert.equal(d({ source: 'model', category_id: 4, confidence: 0.84 }).needs_review, true);
});

test('LLM answers: accepted at ≥ 0.7 only after 50 labels', () => {
  assert.equal(d({ source: 'llm', category_id: 5, confidence: 0.9, reason: ' Swiggy order ' }, 49).needs_review, true);
  const ok = d({ source: 'llm', category_id: 5, confidence: 0.9, reason: ' Swiggy order ' }, 50);
  assert.equal(ok.needs_review, false);
  assert.equal(ok.reason, 'Swiggy order');
  assert.equal(d({ source: 'llm', category_id: 5, confidence: 0.69 }).needs_review, true);
});

test('no answer, an unknown source, or a category that was not offered → unanswered, in review', () => {
  const none = { category_id: null, source: null, confidence: null, reason: null, needs_review: true };
  assert.deepEqual(d(undefined), none);
  assert.deepEqual(d({ source: null, category_id: null }), none);
  assert.deepEqual(d({ source: 'magic', category_id: 4, confidence: 1 }), none);
  assert.deepEqual(d({ source: 'llm', category_id: 99, confidence: 1 }), none, 'Node checks the category too');
  assert.equal(d({ source: 'model', category_id: 4, confidence: 7 }).confidence, 1, 'clamped');
});
