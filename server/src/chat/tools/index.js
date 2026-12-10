// All chat tools in one registry. A call checks its arguments, runs, stores the full result as evidence and returns what the
// model sees. Failures are results too, so the model can read them and try again.
import { todayIst } from '../../lib/dates.js';
import { ToolError } from '../../lib/errors.js';
import { createEvidenceRepo } from '../evidence.js';
import { createSqlRunner } from '../sql-runner.js';
import { getSchema, listAccounts, listCategories } from './catalog.js';
import { createCalculatorHandlers } from '../../calculators/tools.js';
import { anomaliesTool, spendingReviewTool, subscriptionsTool } from './insights.js';
import { ROW_LEVEL_TOOLS, TOOL_SPECS, schemaOf } from './schemas.js';
import { searchTransactions } from './search.js';
import { spendSummary } from './spend.js';
import { runSql } from './sql.js';

/** What the model sees of a full result: rows capped, a note when some were left out. */
function modelView(full, evidenceId, maxRows) {
  const { visible, ...rest } = full;
  const out = { evidence_id: evidenceId, ...rest };
  if (!Array.isArray(full.rows)) return out;
  const cap = Math.min(maxRows, visible ?? Infinity);
  if (full.rows.length > cap) {
    out.rows = full.rows.slice(0, cap);
    out.truncated = true;
    out.note = `showing ${cap} of ${full.rows.length} rows; the totals cover all of them and the evidence panel shows every row`;
  }
  return out;
}

export function createFinanceTools({ db, cfg = {}, now = () => Date.now(), runner = null, maxRows = 50, tax = null, docs = null }) {
  const evidence = createEvidenceRepo(db);
  const budgets = cfg.budgets ?? {};
  const sqlRunner = runner ?? createSqlRunner({
    ...(db.location() ? { path: db.location() } : { snapshot: () => db.serialize() }),
    timeoutMs: budgets.sqlTimeoutMs ?? 3000,
    rowLimit: budgets.sqlRowLimit ?? 500,
  });

  const run = {
    get_schema: () => getSchema(db, { today: todayIst(now()) }),
    spend_summary: (a) => spendSummary(db, a),
    search_transactions: (a) => searchTransactions(db, a),
    run_sql: (a) => runSql(sqlRunner, a),
    spending_review: (a) => spendingReviewTool(db, a),
    subscriptions: (a) => subscriptionsTool(db, a),
    anomalies: (a) => anomaliesTool(db, a),
    list_categories: () => listCategories(db),
    list_accounts: () => listAccounts(db),
    ...createCalculatorHandlers({ db, now }),
    ...(tax ?? {}),   // the tax tools' handlers (tax/tools.js); absent in tests that don't need them
    ...(docs ?? {}),  // search_docs (docs/index.js); it reads ctx.rowsAllowed to keep personal documents private
  };

  /** ctx: { conversationId, messageId, client, rowsAllowed }. Without rowsAllowed, tools that return single rows refuse. */
  async function call(name, args = {}, ctx = {}) {
    if (!TOOL_SPECS[name]) return { error: `unknown tool "${name}"` };
    if (!run[name]) return { error: `${name} is not available on this server` };
    const started = Date.now();
    let full, parsed = args;
    const parse = schemaOf(name).safeParse(args ?? {});
    if (!parse.success) {
      full = { error: `bad arguments: ${parse.error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ')}` };
    } else if (ctx.rowsAllowed === false && ROW_LEVEL_TOOLS.has(name)) {
      parsed = parse.data;
      full = { error: `${name} returns individual transactions, and this client is limited to aggregates; use spend_summary` };
    } else {
      parsed = parse.data;
      try {
        full = await run[name](parsed, ctx);
      } catch (e) {
        if (!(e instanceof ToolError)) console.error(`tool ${name}:`, e);
        full = { error: e instanceof ToolError ? e.message : `${name} failed: ${e.message}` };
      }
    }
    const ms = Date.now() - started;
    const id = evidence.save({ conversationId: ctx.conversationId, messageId: ctx.messageId, tool: name, args: parsed,
      result: full, ms, client: ctx.client ?? 'agent' });
    return modelView(full, id, maxRows);
  }

  return { specs: TOOL_SPECS, names: Object.keys(TOOL_SPECS), call, evidence, close: () => sqlRunner.close() };
}
