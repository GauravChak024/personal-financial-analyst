// The tax tools through Node's MCP server (as the agent calls them).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { callMcpTool } from './chat-fixtures.js';
import { CAS, FORM16, PNL, fakeInvestWorker } from './invest-fixtures.js';
import { startTaxApp } from './tax-fixtures.js';

let app;
const tool = (name, args) => callMcpTool({ url: `${app.base}/mcp`, headers: { 'x-pfa-conversation': 'c_t', 'x-pfa-message': 'm_t' } }, name, args);

/** The raw text of a tool result: arguments that break the schema are refused by the MCP SDK before the handler. */
async function rawText(name, args) {
  const client = new Client({ name: 'fake-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`)));
  try { return (await client.callTool({ name, arguments: args })).content[0].text; } finally { await client.close(); }
}

before(async () => {
  app = await startTaxApp({ investWorker: fakeInvestWorker({ cas: CAS, pnl: PNL, f16: FORM16 }) });
});
after(() => app.close());

test('tax_calc before approval says what to do', async () => {
  const r = await tool('tax_calc', { tax_year: '2025-26', salary: { gross: 1500000 } });
  assert.match(r.error, /not approved yet/);
  assert.match(r.evidence_id, /^e_/);
});

test('tax_calc: both regimes with rupee strings, steps with rules, estimate + version + label', async () => {
  for (const y of ['2024-25', '2025-26']) assert.equal((await app.api(`/api/tax/rules/${y}/approve`, { method: 'POST' })).status, 200);
  const r = await tool('tax_calc', { tax_year: '2025-26', salary: { gross: 1500000 }, deductions: { '80C': 150000 } });
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual([r.estimate, r.label, r.lower, r.saving], [true, 'Estimate from the rules pack, to verify: not tax advice.', 'new', '₹1,13,100.00']);
  assert.match(r.pack_version, /^2025-26@/);
  assert.deepEqual([r.new.total_tax, r.old.total_tax], ['₹97,500.00', '₹2,10,600.00']);
  assert.ok(r.new.steps.some((s) => s.rule === 'regimes.new.standard_deduction_salary'));
  const one = await tool('tax_calc', { tax_year: '2024-25', regime: 'new', other_income: { other: 700000 } });
  assert.equal(one.result.total_tax, '₹0.00');
  assert.match(await rawText('tax_calc', { tax_year: '2025-26', salary: { gros: 1 } }), /salary/);
  assert.match((await tool('tax_calc', { tax_year: '2031-32' })).error, /no rules pack/);
});

test('tax_check, capital_gains and run_sql over v_capital_gains after importing documents', async () => {
  for (const [name, key] of [['cas_a.pdf', 'cas'], ['pnl.xlsx', 'pnl'], ['form16.pdf', 'f16']]) assert.equal((await app.upload(name, key)).status, 201);

  const c = await tool('tax_check', { year: '2025-26' });
  assert.equal(c.error, undefined, c.error);
  assert.deepEqual([c.estimate, c.regime, c.paid], [true, 'new', '₹80,000.00']);
  assert.ok(c.new.steps && !c.old.steps, 'steps only for the regime used');
  assert.ok(c.inputs.some((i) => i.field === 'capital_gains.ltcg_112a' && i.source === 'capital_gains'));

  const head = await tool('capital_gains', { year: '2025-26' });
  assert.equal(head.error, undefined, head.error);
  assert.deepEqual(head.taxable_by_head, { stcg_111a: '₹3,000.00', ltcg_112a: '₹52,496.30', stcg_slab: '₹20,000.00', ltcg_other: '₹0.00' });
  assert.equal(head.exemption_112a.available, '₹1,25,000.00');
  const asset = await tool('capital_gains', { year: '2025-26', group_by: 'asset' });
  assert.deepEqual(asset.rows.map((r) => r.key), ['equity_mf', 'specified_mf', 'listed_equity']);
  const scheme = await tool('capital_gains', { year: '2025-26', group_by: 'scheme' });
  assert.equal(scheme.rows.find((r) => r.key === 'TCS').gain, '₹10,000.00');

  const sql = await tool('run_sql', { sql: "SELECT head, SUM(gain_paise) AS gain_paise FROM v_capital_gains WHERE tax_year = '2025-26' GROUP BY head ORDER BY head" });
  assert.equal(sql.error, undefined, sql.error);
  assert.deepEqual(sql.rows.map((r) => r[0]), ['ltcg_112a', 'stcg_111a', 'stcg_slab']);
  const holdings = await tool('run_sql', { sql: 'SELECT scheme, units FROM v_holdings' });
  assert.equal(holdings.rows.length, 1);
  assert.match((await tool('run_sql', { sql: 'SELECT * FROM cg_lots' })).error, /cg_lots/);
});

test('tax_check with what_if: the real figures with one change, and never a made-up salary', async () => {
  const now = await tool('tax_check', { year: '2025-26' });
  const r = await tool('tax_check', { year: '2025-26', what_if: [{ field: 'deductions.80C', add: 50000 }] });
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual(r.changes.map((c) => c.input), ['80C']);
  const [fresh, old] = r.rows;
  assert.deepEqual([fresh.tax_now, fresh.tax_then, fresh.change_in_tax], [now.new.total_tax, now.new.total_tax, 'no change']);
  assert.equal(old.tax_now, now.old.total_tax);
  assert.ok(r.notes.some((n) => /new regime does not allow 80C/.test(n)));

  const bonus = await tool('tax_check', { year: '2025-26', what_if: [{ field: 'salary.gross', add: 200000 }] });
  assert.match(bonus.rows[0].change_in_tax, /more$/);
  assert.equal((await tool('tax_check', { year: '2025-26' })).total_tax, now.total_tax, 'the real check is untouched');
  assert.match((await tool('tax_check', { year: '2025-26', what_if: [{ field: 'salary.gross' }] })).error, /either add or set/);
  assert.match((await tool('tax_check', { year: '2025-26', what_if: [{ field: 'other_income.other', add: -5 }] })).error, /can't go down/);
  assert.match(await rawText('tax_check', { year: '2025-26', what_if: [{ field: 'salary.net', set: 1 }] }), /field/);
});

test('get_rules: each topic from the pack with its sources', async () => {
  const slabs = await tool('get_rules', { year: '2025-26', topic: 'slabs' });
  assert.deepEqual([slabs.estimate, slabs.new.standard_deduction_salary, slabs.default_regime], [true, 75000, 'new']);
  assert.equal(slabs.sources[0].url, 'https://incometax.gov.in/');
  assert.deepEqual(slabs.unverified, [], 'the pack\'s unverified assumptions travel with every rules answer');
  const cg = await tool('get_rules', { year: '2024-25', topic: 'capital_gains' });
  assert.ok(cg.rows.some((r) => r.effective.to === '2024-07-22' && r.short_term.rate_pct === 15));
  const ded = await tool('get_rules', { year: '2025-26', topic: 'deductions' });
  assert.equal(ded.old.find((d) => d.name === '80C').limit, 150000);
  assert.ok(ded.new_allowed.includes('80CCD(2)'));
  for (const topic of ['rebate', 'surcharge', 'sections']) assert.equal((await tool('get_rules', { year: '2025-26', topic })).error, undefined, topic);
  assert.match(await rawText('get_rules', { year: '2025-26', topic: 'gossip' }), /topic/);
});
