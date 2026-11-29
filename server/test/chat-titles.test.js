// Model-written conversation titles in the background.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelOrReason } from '../src/providers/targets.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createProvidersRepo, seedDefaults } from '../src/providers/repo.js';
import { createLlmGate } from '../src/chat/llm-gate.js';
import { createChatRepo } from '../src/chat/repo.js';
import { cleanTitle, createTitleClient } from '../src/chat/title-client.js';
import { createTitleWriter } from '../src/chat/titles.js';
import { chatDb, fakeAgent } from './chat-fixtures.js';

function setup() {
  const { db } = chatDb();
  const providers = createProvidersRepo(db, memorySecrets());
  seedDefaults(providers, loadConfig());
  return { db, providers, repo: createChatRepo(db) };
}

/** A fake titles client: records questions, answers with `reply` (a string, or an Error to throw). */
function fakeClient(reply = 'Food delivery spending') {
  return { calls: [], async title(llm, q) { this.calls.push({ llm, q }); if (reply instanceof Error) throw reply; return cleanTitle(reply); } };
}

test('cleanTitle: quotes, ending punctuation, 6 words, empty → null', () => {
  assert.equal(cleanTitle('"Food delivery spending."'), 'Food delivery spending');
  assert.equal(cleanTitle('One two three four five six seven eight'), 'One two three four five six');
  assert.equal(cleanTitle('  \n '), null);
  assert.equal(cleanTitle(null), null);
});

test('the request: titles role, temperature 0, JSON schema, thinking off for a local model', async () => {
  const { providers } = setup();
  const { llm, skipped } = modelOrReason(providers, 'titles', { rows: true });
  assert.equal(skipped, null);
  let sent;
  const client = createTitleClient({ fetchImpl: async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"title":"Swiggy and Zomato spend."}' } }] }));
  } });
  assert.equal(await client.title(llm, 'How much did I spend on Swiggy and Zomato?'), 'Swiggy and Zomato spend');
  assert.match(sent.url, /:8090\/v1\/chat\/completions$/);
  assert.equal(sent.body.temperature, 0);
  assert.equal(sent.body.response_format.type, 'json_schema');
  assert.deepEqual(sent.body.chat_template_kwargs, { enable_thinking: false });
  assert.match(sent.body.messages[1].content, /Swiggy and Zomato/);
  const failing = createTitleClient({ fetchImpl: async () => new Response('down', { status: 503 }) });
  await assert.rejects(failing.title(llm, 'x'), /HTTP 503/);
});

test('writer: waits for a running chat, writes the title, never over a rename', async () => {
  const { repo, providers } = setup();
  const gate = createLlmGate();
  const client = fakeClient();
  const writer = createTitleWriter({ repo, providers, gate, client });
  const a = repo.createConversation({ title: 'How much did I spend on food…' });
  let endChat;
  const chat = gate.foreground(() => new Promise((r) => { endChat = r; }));
  writer.afterFirstAnswer(a.id, 'How much did I spend on food delivery last month?');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(client.calls.length, 0, 'the title waits while a chat runs');
  endChat();
  await chat;
  await writer.idle();
  assert.equal(repo.getConversation(a.id).title, 'Food delivery spending');
  assert.equal(repo.getConversation(a.id).title_source, 'auto');

  const b = repo.createConversation({ title: 'first words' });
  repo.updateConversation(b.id, { title: 'My own name' });
  writer.afterFirstAnswer(b.id, 'anything');
  await writer.idle();
  assert.equal(repo.getConversation(b.id).title, 'My own name');
  assert.equal(writer.status().done, 1);
});

test('writer: errors keep the title; an aggregates-only titles provider is never called', async () => {
  const { repo, providers } = setup();
  const broken = createTitleWriter({ repo, providers, client: fakeClient(new Error('model down')) });
  const c = repo.createConversation({ title: 'first words' });
  broken.afterFirstAnswer(c.id, 'q');
  await broken.idle();
  assert.equal(repo.getConversation(c.id).title, 'first words');
  assert.equal(broken.status().failed, 1);

  const cloud = providers.create({ name: 'Cloud', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'm' });
  assert.equal(cloud.privacy_mode, 'aggregates');
  providers.setRole('titles', cloud.id, 'm');
  const client = fakeClient();
  const writer = createTitleWriter({ repo, providers, client });
  writer.afterFirstAnswer(c.id, 'q');
  await writer.idle();
  assert.equal(client.calls.length, 0);
  assert.match(writer.status().last.skipped, /aggregates only/);
});

test('through the chat API: only a conversation\'s first answer asks for a title', async () => {
  const cfg = structuredClone(loadConfig());
  const { db } = chatDb();
  const client = fakeClient('Food delivery this year');
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: fakeAgent(), titleClient: client });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  const base = `http://127.0.0.1:${cfg.app.port}`;
  const ask = async (body) => {
    const r = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text();
    return text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  };
  try {
    const first = await ask({ message: 'How much did I spend on food delivery?' });
    const id = first[0].id;
    assert.equal(first[0].title, 'How much did I spend on food delivery?', 'the first-words title comes at once');
    for (let i = 0; i < 100 && !client.calls.length; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 20));
    const conv = await (await fetch(`${base}/api/conversations`)).json();
    assert.equal(conv.find((c) => c.id === id).title, 'Food delivery this year');
    await ask({ conversation_id: id, message: 'And in March?' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(client.calls.length, 1, 'a follow-up does not rename the conversation');
  } finally {
    server.close();
  }
});
