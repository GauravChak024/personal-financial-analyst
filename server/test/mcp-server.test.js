// The MCP server at /mcp, exercised with the SDK's own client over Streamable HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { chatDb, EXPECT } from './chat-fixtures.js';

let server, base, db;

before(async () => {
  const cfg = structuredClone(loadConfig());
  ({ db } = chatDb());
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: {} });
  server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO conversations (id, created_at, updated_at) VALUES ('c_mcp', ?, ?)`).run(now, now);
  db.prepare(`INSERT INTO messages (id, conversation_id, role, status, created_at) VALUES ('m_mcp', 'c_mcp', 'assistant', 'streaming', ?)`).run(now);
});
after(() => server?.close());

async function connect(headers = {}) {
  const client = new Client({ name: 'pfa-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }));
  return client;
}
const json = (r) => JSON.parse(r.content[0].text);

test('lists the twenty tools (six finance, three insights, four tax, search_docs, six calculators) with their JSON schemas', async () => {
  const client = await connect({ 'x-pfa-conversation': 'c_mcp', 'x-pfa-message': 'm_mcp' });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(),
    ['anomalies', 'capital_gains', 'deposit_calc', 'get_rules', 'get_schema', 'goal_calc', 'inflation_calc', 'list_accounts',
      'list_categories', 'loan_calc', 'returns_calc', 'run_sql', 'search_docs', 'search_transactions', 'sip_calc', 'spend_summary',
      'spending_review', 'subscriptions', 'tax_calc', 'tax_check']);
  const spend = tools.find((t) => t.name === 'spend_summary');
  assert.deepEqual(spend.inputSchema.properties.group_by.enum, ['category', 'group', 'merchant', 'month', 'account']);
  assert.match(spend.description, /paise/);
  await client.close();
});

test('our agent: results carry an evidence_id linked to the message from x-pfa-* headers', async () => {
  const client = await connect({ 'x-pfa-conversation': 'c_mcp', 'x-pfa-message': 'm_mcp' });
  const r = json(await client.callTool({ name: 'spend_summary', arguments: { categories: ['Food delivery'] } }));
  assert.equal(r.total_paise, EXPECT.foodDeliveryOut);
  assert.equal(r.total, '₹1,380.50');
  const ev = db.prepare('SELECT conversation_id, message_id, client, tool FROM evidence WHERE id = ?').get(r.evidence_id);
  assert.deepEqual({ ...ev }, { conversation_id: 'c_mcp', message_id: 'm_mcp', client: 'agent', tool: 'spend_summary' });
  const sql = json(await client.callTool({ name: 'run_sql', arguments: { sql: 'SELECT COUNT(*) AS n FROM v_transactions' } }));
  assert.deepEqual(sql.rows, [[10]]);
  const bad = json(await client.callTool({ name: 'run_sql', arguments: { sql: 'DROP TABLE accounts' } }));
  assert.match(bad.error, /only SELECT/);
  await client.close();
});

test('schema violations are reported to the caller, not crashes', async () => {
  const client = await connect({ 'x-pfa-message': 'm_mcp' });
  const r = await client.callTool({ name: 'search_transactions', arguments: { limit: 500 } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /limit/);
  await client.close();
});

test('an outside client (no x-pfa headers) gets aggregates only', async () => {
  const client = await connect();
  const agg = json(await client.callTool({ name: 'spend_summary', arguments: {} }));
  assert.equal(agg.total_paise, EXPECT.spendOutAll);
  const rows = json(await client.callTool({ name: 'search_transactions', arguments: { text: 'swiggy' } }));
  assert.match(rows.error, /aggregates/);
  assert.equal(db.prepare('SELECT client FROM evidence WHERE id = ?').get(agg.evidence_id).client, 'outside');
  await client.close();
});

test('GET /mcp is refused (stateless server)', async () => {
  const r = await fetch(`${base}/mcp`);
  assert.equal(r.status, 405);
});
