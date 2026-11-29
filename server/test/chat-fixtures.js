// Test helpers: a small, hand-made synthetic ledger for the chat tests, small enough to check every answer by hand.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WorkerError } from '../src/lib/errors.js';
import { openDb } from '../src/db/index.js';

const NOW = '2026-04-01T00:00:00.000Z';

// [account, date, paise, balance, narration, counterparty, category name | null, is_transfer]
export const ROWS = [
  ['sav', '2026-01-05', 10000000, 10000000, 'NEFT CR ACME PAYROLL SALARY JAN', 'ACME PAYROLL', 'Salary', 0],
  ['sav', '2026-01-10', -45000, 9955000, 'UPI/SWIGGY/ORDER 1', 'SWIGGY', 'Food delivery', 0],
  ['sav', '2026-01-12', -32050, 9922950, 'UPI/ZOMATO/ORDER 2', 'ZOMATO', 'Food delivery', 0],
  ['sav', '2026-01-15', -500000, 9422950, 'CC BILL PAYMENT XX9876', null, 'Credit card bill', 1],
  ['card', '2026-01-15', 500000, null, 'PAYMENT RECEIVED THANK YOU', null, 'Credit card bill', 1],
  ['card', '2026-01-20', -249900, null, 'AMAZON PAY INDIA', 'AMAZON', 'Shopping', 0],
  ['sav', '2026-03-03', -61000, 9361950, 'UPI/SWIGGY/ORDER 3', 'SWIGGY', 'Food delivery', 0],
  ['card', '2026-03-08', -64900, null, 'NETFLIX.COM', 'NETFLIX', 'Subscriptions', 0],
  ['sav', '2026-03-09', -10000, 9351950, 'UPI/RAMESH K/LUNCH', 'RAMESH K', null, 0],
  ['sav', '2026-03-31', -2500000, 6851950, 'IMPS RENT MARCH LANDLORD', 'LANDLORD', 'Rent', 0],
];

// Hand-checked answers.
export const EXPECT = {
  foodDeliveryOut: 45000 + 32050 + 61000,                     // 1,38,050 paise = ₹1,380.50
  spendOutAll: 45000 + 32050 + 249900 + 61000 + 64900 + 10000 + 2500000,   // transfers excluded
  months: ['2026-01', '2026-02', '2026-03'],
  savBalance: 6851950,
};

/** An in-memory app.db with every migration and the rows above. Returns { db, ids: { sav, card } }. */
export function chatDb() {
  const db = openDb(':memory:');
  const acc = db.prepare(`INSERT INTO accounts (bank, type, nickname, last4, created_at, updated_at) VALUES (?,?,?,?,?,?)`);
  const sav = Number(acc.run('HDFC', 'savings', 'Salary account', '1234', NOW, NOW).lastInsertRowid);
  const card = Number(acc.run('ICICI', 'credit_card', 'Card', '9876', NOW, NOW).lastInsertRowid);
  const imp = db.prepare(`INSERT INTO imports (account_id, file_hash, status, created_at) VALUES (?,?,'committed',?)`);
  const imports = { sav: Number(imp.run(sav, 'h-sav', NOW).lastInsertRowid), card: Number(imp.run(card, 'h-card', NOW).lastInsertRowid) };
  const ids = { sav, card };
  const cat = db.prepare('SELECT id FROM categories WHERE name = ?');
  const ins = db.prepare(`INSERT INTO transactions (account_id, import_id, date, amount_paise, balance_paise, narration,
    counterparty, txn_hash, is_transfer, category_id, category_source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  ROWS.forEach(([a, date, paise, bal, narr, cp, catName, tr], i) => {
    const categoryId = catName ? cat.get(catName).id : null;
    ins.run(ids[a], imports[a], date, paise, bal, narr, cp, `hash-${i}`, tr, categoryId, catName ? 'user' : null, NOW);
  });
  return { db, ids };
}

/** Call one tool on Node's MCP server the way the agent does: the URL and x-pfa-* headers from the /chat request. */
export async function callMcpTool(mcp, name, args) {
  const client = new Client({ name: 'fake-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: mcp.headers } }));
  try {
    return JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  } finally {
    await client.close();
  }
}

/**
 * A fake Python agent (POST /chat per the contract) that really calls Node's MCP tools, then streams scripted events.
 * mode: ok | search (a row-level tool) | error (the agent reports an error) | incomplete (no final) | hang (waits for
 * the abort) | unreachable (the worker can't be reached).
 */
export function fakeAgent() {
  return {
    mode: 'ok',
    calls: [],
    aborted: false,
    async *chat(body, { signal }) {
      this.calls.push(body);
      const mode = this.mode;
      if (mode === 'unreachable') throw new WorkerError('AI worker is not reachable (is it running on :8701?)', 'worker_unavailable', 503);
      yield { type: 'status', text: 'Routing' };
      yield { type: 'route', skill: 'spending-questions', thinking: !!body.thinking, skill_version: 'a1b2c3d4e5', prompts_version: 'f6a7b8c9d0' };
      const [tool, args] = mode === 'search' ? ['search_transactions', { text: 'swiggy' }] : ['spend_summary', { categories: ['Food delivery'] }];
      yield { type: 'tool_call', id: 't1', name: tool, args };
      const r = await callMcpTool(body.mcp, tool, args);
      yield { type: 'tool_result', id: 't1', name: tool, evidence_id: r.evidence_id, summary: r.error ?? `total ${r.total}` };
      if (mode === 'error') { yield { type: 'error', code: 'llm_unavailable', message: 'LLM endpoint not reachable' }; return; }
      yield { type: 'token', text: 'You spent ' };
      if (mode === 'hang') {
        await new Promise((_, reject) => signal.addEventListener('abort', () => { this.aborted = true; reject(signal.reason); }, { once: true }));
      }
      yield { type: 'token', text: `${r.total ?? r.error}.` };
      yield { type: 'trace', provider: 'local', model: 'llm', prompt_tokens: 1820, completion_tokens: 96, ttft_ms: 140, total_ms: 2100,
        cache_tokens: 1500, tool_calls: 1, outcome: 'ok' };
      if (mode === 'incomplete') return;
      yield { type: 'final', answer: `You spent ${r.total ?? r.error} on food delivery.`, evidence_ids: [r.evidence_id],
        skill: 'spending-questions', model: 'llm', thinking: !!body.thinking, budget_exhausted: false, data_left_laptop: false };
    },
  };
}

/** The fake agent plus other fake worker methods, as one worker. */
export function workerWith(agent, ...fakes) {
  for (const fake of fakes) {
    for (const [name, fn] of Object.entries(fake ?? {})) if (typeof fn === 'function') agent[name] = (...args) => fake[name](...args);
  }
  return agent;
}
