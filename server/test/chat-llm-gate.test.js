// Chat goes first: background work waits for the model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLlmGate } from '../src/chat/llm-gate.js';
import { createCategoriser } from '../src/categorise/service.js';
import { createProvidersRepo, seedDefaults } from '../src/providers/repo.js';
import { memorySecrets } from '../src/secrets.js';
import { loadConfig } from '../src/config.js';
import { chatDb } from './chat-fixtures.js';

const tick = () => new Promise((r) => setTimeout(r, 20));

test('gate: background waits for every running chat, then all waiters go', async () => {
  const gate = createLlmGate();
  await gate.whenIdle();                       // nothing running: no wait
  let endA, endB;
  const a = gate.foreground(() => new Promise((r) => { endA = r; }));
  const b = gate.foreground(() => new Promise((r) => { endB = r; }));
  const order = [];
  const w1 = gate.whenIdle().then(() => order.push('bg1'));
  const w2 = gate.whenIdle().then(() => order.push('bg2'));
  await tick();
  assert.deepEqual(gate.status().chats_running, 2);
  assert.deepEqual(gate.status().background_waiting, 2);
  endA('a');
  assert.equal(await a, 'a');
  await tick();
  assert.deepEqual(order, [], 'one chat still running');
  endB('b');
  await Promise.all([b, w1, w2]);
  assert.deepEqual(order, ['bg1', 'bg2']);
  assert.equal(gate.status().waits, 2);
});

test('gate: a failing chat still releases the background', async () => {
  const gate = createLlmGate();
  const chat = gate.foreground(async () => { await tick(); throw new Error('boom'); });
  const bg = gate.whenIdle();
  await assert.rejects(chat, /boom/);
  await bg;
  assert.equal(gate.status().chats_running, 0);
});

test('categoriser: an LLM batch waits while a chat runs; training does not', async () => {
  const { db } = chatDb();
  const cfg = structuredClone(loadConfig());
  const providers = createProvidersRepo(db, memorySecrets());
  seedDefaults(providers, cfg);
  const calls = [];
  const worker = {
    async categorize({ transactions, use_llm }) {
      calls.push({ at: 'categorize', use_llm });
      return { results: transactions.map((t) => ({ id: t.id, category_id: null, confidence: null, source: null, reason: null, examples: [] })),
        model_version: null, llm: null };
    },
    async train() { calls.push({ at: 'train' }); return { examples_indexed: 0, candidate: null, active: null, promoted: false, reason: 'x' }; },
  };
  const gate = createLlmGate();
  const cat = createCategoriser({ db, cfg, providers, worker, gate });

  let endChat;
  const chat = gate.foreground(() => new Promise((r) => { endChat = r; }));
  const run = cat.run();
  await tick();
  assert.deepEqual(calls, [], 'the LLM batch is waiting for the chat');
  assert.equal(gate.status().background_waiting, 1);
  await cat.train();                           // embeddings only: not gated
  assert.deepEqual(calls.map((c) => c.at), ['train']);
  endChat();
  await chat;
  const summary = await run;
  assert.deepEqual(calls.map((c) => c.at), ['train', 'categorize']);
  assert.equal(calls[1].use_llm, true);
  assert.equal(summary.unanswered, 1, JSON.stringify(summary));   // the one uncategorised row went to the worker
});
