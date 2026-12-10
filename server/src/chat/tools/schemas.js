// What the model sees of each tool: name, description, arguments. Written for a small model: what it's for, when to use it.
import * as z from 'zod';
import { TAX_TOOL_SPECS } from '../../tax/tool-specs.js';
import { DOCS_TOOL_SPECS } from '../../docs/tool-spec.js';
import { CALC_TOOL_SPECS } from '../../calculators/tool-specs.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const direction = z.enum(['out', 'in']);

export const TOOL_SPECS = {
  get_schema: {
    description: 'The data you can query: the views and their columns, the categories (with their groups), the ' +
      'accounts, the date range of the data, today\'s date, the current financial year and example SQL. Call it ' +
      'before writing SQL with run_sql.',
    shape: {},
  },
  spend_summary: {
    description: 'Totals of money spent (direction "out", the default) or received ("in"), grouped by category, ' +
      'group, merchant, month or account, for a date range. Use it for "how much did I spend on …", "spending by ' +
      'category", "monthly trend", "top merchants". Money between your own accounts (transfers, card-bill ' +
      'payments) is left out unless include_transfers is true. Amounts are paise (integers) with a ready-made ' +
      'rupee string: copy those, never compute your own.',
    shape: {
      group_by: z.enum(['category', 'group', 'merchant', 'month', 'account']).default('category')
        .describe('what each row totals: a category, a category group, a merchant (counterparty), a month, an account'),
      from: date.optional().describe('first day, inclusive (YYYY-MM-DD); default: the first day with data'),
      to: date.optional().describe('last day, inclusive (YYYY-MM-DD); default: the last day with data'),
      categories: z.array(z.string().min(1).max(80)).max(20).optional()
        .describe('only these categories or category groups (names from get_schema / list_categories)'),
      accounts: z.array(z.string().min(1).max(80)).max(10).optional()
        .describe('only these accounts (nickname, bank or last 4 digits)'),
      direction: direction.default('out').describe('"out" = money spent (default), "in" = money received'),
      include_transfers: z.boolean().default(false).describe('count money between your own accounts too'),
    },
  },
  search_transactions: {
    description: 'Find and list individual transactions: e.g. every Netflix charge, the largest purchases last ' +
      'month, payments to a person. Filters combine with AND. Returns the rows (newest first, or largest first) ' +
      'plus the count and totals of everything that matched. amount_paise is signed: negative = money out.',
    shape: {
      // an empty text means "no filter": the 9B fills it in as "" when the question names no merchant
      text: z.string().max(100).optional().describe('words in the narration or the counterparty, e.g. "netflix"; leave it out to search everything'),
      category: z.string().max(80).optional().describe('a category or category group name'),
      account: z.string().max(80).optional().describe('account nickname, bank or last 4 digits'),
      from: date.optional().describe('first day, inclusive (YYYY-MM-DD)'),
      to: date.optional().describe('last day, inclusive (YYYY-MM-DD)'),
      min_paise: z.number().int().min(0).optional().describe('smallest absolute amount, in paise (₹1 = 100 paise)'),
      max_paise: z.number().int().min(0).optional().describe('largest absolute amount, in paise'),
      direction: direction.optional().describe('"out" = money spent, "in" = money received; default both'),
      limit: z.number().int().min(1).max(50).default(20).describe('rows to show (at most 50); counts and totals cover all matches'),
      order: z.enum(['date', 'amount']).default('date').describe('"date" = newest first, "amount" = largest first'),
    },
  },
  run_sql: {
    description: 'Run one read-only SQL SELECT (SQLite) over the views v_transactions, v_monthly_category, ' +
      'v_merchants, v_accounts, v_capital_gains, v_holdings, for questions the other tools can\'t answer. ' +
      'Call get_schema first. Money columns ' +
      'are integer paise: name money results *_paise (e.g. SUM(amount_paise) AS spent_paise) and a rupee string ' +
      'column is added for each. On an error, read the message, fix the SQL and try again.',
    shape: {
      sql: z.string().min(1).max(8000).describe('one SELECT or WITH … SELECT statement'),
    },
  },
  spending_review: {
    description: 'A review of one month\'s spending against your own history: each category vs its average over ' +
      'the months before (change in rupees and %), the changes big enough to mention (observations, each with a ' +
      'ready-made sentence), merchants new this month, and what active subscriptions cost per month. Use it for ' +
      '"review my spending", "how was last month", "what changed", "am I spending more than usual". Default: the ' +
      'last full month of your data. Quote its figures; never advise products.',
    shape: {
      period: z.string().regex(/^\d{4}-\d{2}$/, 'a month as YYYY-MM').optional()
        .describe('the month to review (YYYY-MM); default: the last full month of the data'),
      compare_months: z.number().int().min(1).max(12).default(6)
        .describe('how many months before it make the average (default 6)'),
    },
  },
  subscriptions: {
    description: 'Subscriptions and other recurring payments found in your transactions: merchant, interval ' +
      '(weekly/monthly/quarterly/yearly), typical amount, monthly cost, last charge, next expected charge, whether ' +
      'it is still active, and price rises (from, to, month). Single charges in the Subscriptions category are listed ' +
      'as possibly yearly. Use it for "what subscriptions do I have", "did any subscription get more expensive", ' +
      '"what do my subscriptions cost per month".',
    shape: {
      active_only: z.boolean().default(false).describe('only subscriptions still being charged'),
    },
  },
  anomalies: {
    description: 'Possible problems in your spending: duplicate charges (same merchant and amount within 2 days, ' +
      'not refunded) and unusually large amounts (far above that merchant\'s or category\'s usual), each with the ' +
      'reason and the transactions. Use it for "any duplicate charges", "anything unusual", "was I charged twice".',
    shape: {
      from: date.optional().describe('first day, inclusive (YYYY-MM-DD); default: the first day with data'),
      to: date.optional().describe('last day, inclusive (YYYY-MM-DD); default: the last day with data'),
    },
  },
  ...TAX_TOOL_SPECS,   // tax_calc, tax_check, capital_gains, get_rules (tax/tool-specs.js)
  ...DOCS_TOOL_SPECS,  // search_docs (docs/tool-spec.js)
  ...CALC_TOOL_SPECS,  // sip, goal, returns, deposit, inflation, loan (calculators/tool-specs.js)
  list_categories: {
    description: 'All categories with their group and kind (expense, income, investment, transfer, other).',
    shape: {},
  },
  list_accounts: {
    description: 'Your accounts: bank, type, nickname, last 4 digits, the date range of their data and the latest balance.',
    shape: {},
  },
};

/** Tools that return individual rows (not just totals): off for clients limited to aggregates. */
export const ROW_LEVEL_TOOLS = new Set(['search_transactions', 'run_sql', 'anomalies']);   // anomalies names single charges

export const schemaOf = (name) => z.object(TOOL_SPECS[name].shape);
