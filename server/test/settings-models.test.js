import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { listModels } from '../src/providers/models.js';

test('listModels: strips Gemini\'s "models/" prefix, sends the key, puts chat models first', async () => {
  let auth;
  const srv = http.createServer((req, res) => {
    auth = req.headers.authorization;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'models/gemini-3.5-flash-tts' }, { id: 'models/gemini-3.5-flash-lite' }] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const out = await listModels({ type: 'openai_compatible', base_url: `http://127.0.0.1:${srv.address().port}/v1beta/openai/` }, 'k-123');
    assert.equal(auth, 'Bearer k-123');
    assert.deepEqual(out.map((m) => [m.id, m.chat]), [['gemini-3.5-flash-lite', true], ['gemini-3.5-flash-tts', false]]);
  } finally { srv.close(); }
});

test('listModels: 401 says to check the key', async () => {
  const srv = http.createServer((_req, res) => { res.statusCode = 401; res.end('{"error":"invalid"}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(listModels({ type: 'openai_compatible', base_url: `http://127.0.0.1:${srv.address().port}/v1` }, 'x'), /check the API key/);
  } finally { srv.close(); }
});
