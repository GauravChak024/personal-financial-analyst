// Retraining is coalesced: never two /train calls at once, and a burst of fixes costs at most two calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTrainer } from '../src/categorise/trainer.js';

test('bursts of schedule() run one /train at a time, plus one follow-up', async () => {
  let inFlight = 0, maxInFlight = 0, calls = 0, labels = 1;
  const saved = [];
  const repo = { labelsForTraining: () => Array(labels).fill({}), saveTrainResult: (res, n) => saved.push([res.candidate.version, n]) };
  const categories = { forWorker: () => [{ id: 1, name: 'A' }] };
  const worker = {
    async train({ labels: l }) {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); calls++;
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return { candidate: { version: `v${calls}` }, active: null, promoted: false, examples_indexed: l.length };
    },
  };
  const trainer = createTrainer({ repo, categories, worker });
  for (let i = 0; i < 10; i++) { labels += 10; trainer.schedule(); }
  await trainer.idle();
  assert.equal(maxInFlight, 1);
  assert.equal(calls, 2, 'first call + one follow-up for everything scheduled meanwhile');
  assert.deepEqual(saved, [['v1', 11], ['v2', 101]], 'the follow-up sees every label added meanwhile');
  // An explicit train while idle runs once more and reports the result.
  await trainer.schedule();
  assert.equal(calls, 3);
  assert.equal(trainer.status().last.ok, true);
});
