import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

let server, base, secrets, cfg;
const testerCalls = [];

before(async () => {
  cfg = structuredClone(loadConfig());
  secrets = memorySecrets();
  const fakeTester = async (p, key, opts) => {
    testerCalls.push({ id: p.id, key, opts });
    return { ok: true, results: [] };
  };
  const fakeListModels = async (p, key) => {
    if (key !== 'gsk-good-key-0001') throw new Error('HTTP 401 (check the API key)');
    return [{ id: 'openai/gpt-oss-120b', context_length: 131072, chat: true }, { id: 'whisper-large-v3', chat: false }];
  };
  const app = createApp({ db: openDb(':memory:'), secrets, cfg, tester: fakeTester, listModels: fakeListModels });
  server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
});
after(() => server.close());

const api = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};

test('first run: one local model, mapped to every role that needs one', async () => {
  const { body: list } = await api('/api/settings/providers');
  assert.equal(list.length, 1);
  assert.ok(list.every((p) => p.privacy_mode === 'local' && p.base_url.startsWith('http://127.0.0.1:')));
  const { body: roles } = await api('/api/settings/roles');
  assert.deepEqual(roles.mapping.map((r) => r.role).sort(),
    ['categorisation', 'chat', 'deep_job', 'titles']);
});

test('API key goes to the credential store and is never returned', async () => {
  const key = 'sk-test-abcdefgh1234';
  const { status, body } = await api('/api/settings/providers', { method: 'POST', body: {
    name: 'Cloud', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'm', api_key: key } });
  assert.equal(status, 201);
  assert.equal(body.has_key, true);
  assert.equal(body.key_last4, '1234');
  const all = JSON.stringify((await api('/api/settings/providers')).body);
  assert.ok(!all.includes(key) && !all.includes('key_ref'), 'key or key_ref leaked to the browser');
  assert.equal(secrets.get(`provider:${body.id}`), key);
  // Remote providers default to aggregates only.
  assert.equal(body.privacy_mode, 'aggregates');

  // The tester gets the real key server-side.
  await api(`/api/settings/providers/${body.id}/test`, { method: 'POST' });
  assert.equal(testerCalls.at(-1).key, key);

  // Clearing the key removes it from the store.
  await api(`/api/settings/providers/${body.id}`, { method: 'PUT', body: { api_key: '' } });
  assert.equal(secrets.get(`provider:${body.id}`), null);
  assert.equal((await api(`/api/settings/providers`)).body.find((p) => p.id === body.id).has_key, false);
});

test('a key the store has lost (Docker keeps keys in memory) is shown as missing', async () => {
  const { body } = await api('/api/settings/providers', { method: 'POST', body: {
    name: 'Forgotten', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'm', api_key: 'sk-test-0001' } });
  assert.equal(body.has_key, true);
  secrets.delete(`provider:${body.id}`);
  assert.equal((await api('/api/settings/providers')).body.find((p) => p.id === body.id).has_key, false);
  assert.match((await api('/api/settings/key-place')).body.place, /memory/);
});

test('privacy and URL rules', async () => {
  const bad = await api('/api/settings/providers', { method: 'POST', body: {
    name: 'X', type: 'openai_compatible', base_url: 'https://api.example.com/v1', privacy_mode: 'local' } });
  assert.equal(bad.status, 400);
  const plainHttp = await api('/api/settings/providers', { method: 'POST', body: {
    name: 'Y', type: 'openai_compatible', base_url: 'http://api.example.com/v1' } });
  assert.equal(plainHttp.status, 400, 'remote http must be refused');
  // Moving a local provider to a remote URL drops it to aggregates.
  const { body: list } = await api('/api/settings/providers');
  const local = list.find((p) => p.type === 'llamacpp');
  const { body: moved } = await api(`/api/settings/providers/${local.id}`, { method: 'PUT', body: { base_url: 'https://gpu.example.com/v1' } });
  assert.equal(moved.privacy_mode, 'aggregates');
  // Put it back so later tests see the first-run state.
  const back = await api(`/api/settings/providers/${local.id}`, { method: 'PUT', body: { base_url: local.base_url, privacy_mode: 'local' } });
  assert.equal(back.body.privacy_mode, 'local');
});

test('a provider used by a role cannot be deleted', async () => {
  const { body: roles } = await api('/api/settings/roles');
  const r = await api(`/api/settings/providers/${roles.mapping[0].provider_id}`, { method: 'DELETE' });
  assert.equal(r.status, 400);
});

test('DNS-rebinding and cross-site requests are refused', async () => {
  // fetch() won't let us override Host, so use a raw request.
  const status = await new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: cfg.app.port, path: '/api/settings/providers', headers: { host: 'evil.example:80' } },
      (r) => { r.resume(); res(r.statusCode); }).on('error', rej);
  });
  assert.equal(status, 421);
  const cross = await api('/api/settings/providers', { method: 'POST', headers: { origin: 'https://evil.example' },
    body: { name: 'Z', type: 'llamacpp', base_url: 'http://127.0.0.1:9/v1' } });
  assert.equal(cross.status, 403);
});

test('local is the default: escalation is off on first run', async () => {
  const { body } = await api('/api/settings/roles');
  assert.ok(body.roles.includes('escalation'));
  assert.deepEqual(body.optional, ['escalation']);
  assert.equal(body.mapping.find((r) => r.role === 'escalation'), undefined);
  assert.ok(body.mapping.every((r) => r.privacy_mode === 'local'));
});

test('connect a cloud preset, list its models, use it for escalation, then turn escalation off', async () => {
  const { body: presets } = await api('/api/settings/presets');
  const groq = presets.find((p) => p.id === 'groq');
  assert.equal(groq.recommended, 'openai/gpt-oss-120b');

  const { body: prov } = await api('/api/settings/providers', { method: 'POST', body: {
    name: 'Groq', type: groq.type, base_url: groq.base_url, context_length: groq.context_length, api_key: 'gsk-good-key-0001' } });
  assert.equal(prov.privacy_mode, 'aggregates');

  const models = await api(`/api/settings/providers/${prov.id}/models`, { method: 'POST' });
  assert.equal(models.status, 200);
  assert.deepEqual(models.body.map((m) => m.id), ['openai/gpt-oss-120b', 'whisper-large-v3']);

  await api(`/api/settings/providers/${prov.id}`, { method: 'PUT', body: { model: groq.recommended } });
  const set = await api('/api/settings/roles/escalation', { method: 'PUT', body: { provider_id: prov.id, model: groq.recommended } });
  assert.equal(set.status, 200);
  const { body: roles } = await api('/api/settings/roles');
  const esc = roles.mapping.find((r) => r.role === 'escalation');
  assert.equal(esc.provider_name, 'Groq');
  assert.equal(esc.privacy_mode, 'aggregates');
  // Everything else is still local.
  assert.ok(roles.mapping.filter((r) => r.role !== 'escalation').every((r) => r.privacy_mode === 'local'));

  assert.equal((await api(`/api/settings/providers/${prov.id}`, { method: 'DELETE' })).status, 400, 'in use by escalation');
  assert.equal((await api('/api/settings/roles/escalation', { method: 'DELETE' })).status, 204);
  assert.equal((await api('/api/settings/roles/chat', { method: 'DELETE' })).status, 400, 'required roles cannot be cleared');
  assert.equal((await api(`/api/settings/providers/${prov.id}`, { method: 'DELETE' })).status, 204);
});

test('a bad key gives a clear error when listing models', async () => {
  const { body: prov } = await api('/api/settings/providers', { method: 'POST', body: {
    name: 'Groq bad', type: 'openai_compatible', base_url: 'https://api.groq.com/openai/v1', api_key: 'wrong' } });
  const r = await api(`/api/settings/providers/${prov.id}/models`, { method: 'POST' });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /check the API key/);
  assert.ok(!JSON.stringify(r.body).includes('wrong'), 'the key never appears in errors');
});
