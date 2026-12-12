// GET /api/dashboard and GET /api/transactions over the small hand-checked ledger.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { periodsFor } from '../src/dashboard/periods.js';
import { dashboardSummary } from '../src/dashboard/summary.js';
import { createFinanceTools } from '../src/chat/tools/index.js';
import { chartFor, rupees, wantsChart } from '../../web/lib/chart-specs.js';
import { chatDb, EXPECT, ROWS } from './chat-fixtures.js';

let server, base, db;
before(async () => {
  const cfg = structuredClone(loadConfig());
  ({ db } = chatDb());
  server = await new Promise((res) => { const s = createApp({ db, secrets: memorySecrets(), cfg, worker: {} }).listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}/api`;
});
after(() => server.close());
const get = async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };

test('dashboard: opens on the newest financial year, months without gaps, transfers left out, shares of the total', async () => {
  const { body: d } = await get('/dashboard');
  assert.deepEqual([d.period.id, d.period.from, d.period.to], ['fy-2025-26', '2026-01-05', '2026-03-31']);
  assert.equal(d.totals.out.paise, EXPECT.spendOutAll);
  assert.deepEqual([d.totals.in.text, d.totals.kept.paise], ['₹1,00,000.00', 10000000 - EXPECT.spendOutAll]);
  assert.deepEqual(d.months.map((m) => m.month), EXPECT.months);
  assert.equal(d.months[1].out_paise, 0);
  assert.equal(d.categories[0].category, 'Rent');
  assert.ok(Math.abs(d.categories.reduce((s, c) => s + c.share_pct, 0) - 100) < 0.5);
  assert.ok(d.categories.every((c) => c.category_id));
  assert.equal((await get('/dashboard?period=nope')).status, 400);
});

test('dashboard totals are what the chat\'s spend_summary says for the same days', async () => {
  const { body: d } = await get('/dashboard?period=all');
  const tools = createFinanceTools({ db });
  const s = await tools.call('spend_summary', { from: d.period.from, to: d.period.to });
  assert.equal(d.totals.out.text, s.total);
  assert.deepEqual(d.categories.map((c) => [c.category, c.amount]), s.rows.map((r) => [r.key, r.amount]));
  tools.close();
});

test('periods come from the data: financial years newest first, recent months, everything; an empty app says so', () => {
  const ids = (a, b) => periodsFor(a, b).map((p) => p.id);
  assert.deepEqual(ids('2024-02-10', '2025-05-20'), ['fy-2025-26', 'fy-2024-25', 'fy-2023-24', '3m', '6m', 'all']);
  assert.deepEqual(ids('2026-09-01', '2026-12-10'), ['fy-2026-27', '3m', 'all']);
  assert.deepEqual(periodsFor('2024-02-10', '2025-05-20').at(-3), { id: '3m', label: 'Last 3 months', from: '2025-03-01', to: '2025-05-20' });
  assert.deepEqual(dashboardSummary(openDb(':memory:')), { empty: true, periods: [] });
});

test('transactions: pages, totals over every match, and each filter', async () => {
  const all = (await get('/transactions?limit=3')).body;
  assert.deepEqual([all.total, all.rows.length, all.rows[0].date], [ROWS.length, 3, '2026-03-31']);
  assert.equal((await get('/transactions?limit=3&offset=9')).body.rows.length, 1);
  const total = async (q) => (await get(`/transactions?${q}`)).body.total;
  assert.equal(await total('q=swiggy'), 2);
  assert.equal(await total('transfers=hide'), 8);
  assert.equal(await total('transfers=only'), 2);
  assert.equal(await total('category_id=none'), 1);
  assert.equal(await total('direction=in&transfers=hide'), 1);
  assert.equal(await total('min=450&max=650'), 3);
  assert.equal(await total('from=2026-01-10&to=2026-01-15'), 4);
  const food = db.prepare(`SELECT id, parent_id FROM categories WHERE name = 'Food delivery'`).get();
  assert.equal(await total(`category_id=${food.id}`), 3);
  assert.ok(await total(`category_id=${food.parent_id}`) >= 3, 'a group brings its categories');
  const hit = (await get(`/transactions?category_id=${food.id}`)).body;
  assert.equal(hit.out_paise, EXPECT.foodDeliveryOut);
  assert.equal((await get('/transactions?sort=largest')).body.rows[0].amount, '₹1,00,000.00');
  for (const bad of ['limit=0', 'limit=999', 'from=yesterday', 'min=abc', 'direction=sideways', 'category_id=x', 'sort=random', 'q=%25']) {
    const r = await get(`/transactions?${bad}`);
    assert.equal(r.status, bad.startsWith('q=') ? 200 : 400, bad);
  }
  assert.equal(await total('q=%25'), 0, 'a % is searched for, not a wildcard');
});

// ── charts ───────────────────────────────────────────────────────────────────
test('rupees: display strings only; wantsChart: only when asked', () => {
  assert.deepEqual([rupees('₹1,23,456.50'), rupees('-₹500'), rupees('12%'), rupees(5)], [123456.5, -500, null, null]);
  assert.ok(wantsChart('Show me a pie chart of my spending') && wantsChart('plot it') && !wantsChart('How much rent did I pay?'));
});

test('a chart follows the evidence: months as columns, categories ranked with a tail note, one figure is no chart', async () => {
  const tools = createFinanceTools({ db });
  const spec = async (tool, args) => chartFor(tool, tools.evidence.get((await tools.call(tool, args)).evidence_id).result);
  const months = await spec('spend_summary', { group_by: 'month' });
  assert.deepEqual([months.kind, months.labels, months.series[0].values[1]], ['columns', EXPECT.months, 0]);
  assert.equal((await spec('spend_summary', {})).kind, 'bars');
  assert.equal(await spec('spend_summary', { categories: ['Food delivery'] }), null);
  const parts = { group_by: 'category', direction: 'out', total_paise: 100000, rows: Array.from({ length: 10 }, (_, i) => ({ key: `C${i}`, amount_paise: 10000 })) };
  const pie = chartFor('spend_summary', parts, 'a pie chart of my spending');
  assert.deepEqual([pie.kind, pie.labels.length, pie.labels[0], pie.labels.at(-1)], ['pie', 7, 'C0 · 10%', 'Other · 40%']);
  assert.equal(chartFor('spend_summary', parts, 'a chart of my spending').kind, 'bars');
  const sip = await spec('sip_calc', { monthly: 10000, years: 10, annual_return_pct: 12 });
  assert.deepEqual([sip.kind, sip.labels.length, sip.series[0].values.at(-1)], ['lines', 10, 2323391]);
  assert.equal((await spec('sip_calc', { monthly: 10000, years: 10 })).labels.join(), '8%,10%,12%');
  const loan = await spec('loan_calc', { principal: 5000000, years: 20, annual_rate_pct: 8.5 });
  assert.deepEqual([loan.kind, loan.series.map((s) => s.name)], ['stacked', ['Interest', 'Principal']]);
  const sql = await spec('run_sql', { sql: `SELECT month, SUM(out_paise) AS spent_paise FROM v_monthly_category GROUP BY month ORDER BY month DESC` });
  assert.deepEqual([sql.kind, sql.labels], ['columns', EXPECT.months]);
  assert.equal(await spec('run_sql', { sql: 'SELECT COUNT(*) AS n FROM v_transactions' }), null);
  assert.equal(chartFor('search_docs', { results: [] }), null);
  const many = chartFor('spend_summary', { group_by: 'merchant', direction: 'out', rows: Array.from({ length: 30 }, (_, i) => ({ key: `M${i}`, amount_paise: 100 * (30 - i) })) });
  assert.equal(many.labels.length, 12);
  assert.match(many.note, /12 largest of 30/);
  tools.close();
});
