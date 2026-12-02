// Test helpers for investments tests.
import { readFileSync } from 'node:fs';
import { WorkerError } from '../src/lib/errors.js';

const r = (rupees) => Math.round(rupees * 100);
const txn = (date, type, units, rupees) => ({ date, type, units, nav: null, amount_paise: rupees === null ? null : r(rupees) });

export const CAS = {
  statement_period: { from: '2024-04-01', to: '2026-03-31' }, source: 'cams', cas_type: 'detailed',
  folios: [{
    folio: '1234567/89', amc: 'PPFAS Mutual Fund',
    schemes: [{
      name: 'Parag Parikh Flexi Cap Fund - Direct Growth', isin: 'INF879O01027', amfi_code: '122639',
      asset_class: 'equity_mf', asset_class_source: 'amfi', nav_2018_01_31: null,
      transactions: [
        txn('2024-04-10', 'purchase', 100, 50000), txn('2024-04-10', 'stamp_duty', null, 2.5),
        txn('2024-05-10', 'purchase', 100, 55000),
        txn('2025-06-10', 'redemption', -150, -120000), txn('2025-06-10', 'stt', null, 1.2),
      ],
      close_units: 50, valuation_paise: r(45000),
    }, {
      name: 'HDFC Liquid Fund - Direct Growth', isin: 'INF179KB1HP9', amfi_code: '119091',
      asset_class: 'specified_mf', asset_class_source: 'amfi', nav_2018_01_31: null,
      transactions: [txn('2024-06-01', 'purchase', 100, 300000), txn('2025-11-01', 'redemption', -100, -320000)],
      close_units: 0, valuation_paise: 0,
    }],
  }],
  totals: { folios: 1, schemes: 2, transactions: 7 }, checks: [{ name: 'closing units match', ok: true }], warnings: [],
};

/** The same statement a month later: every earlier row plus one new SIP. */
export const CAS_LATER = structuredClone(CAS);
CAS_LATER.statement_period.to = '2026-04-30';
CAS_LATER.folios[0].schemes[0].transactions.push(txn('2026-04-10', 'purchase', 10, 9000));
CAS_LATER.folios[0].schemes[0].close_units = 60;

const lot = (name, buy, sell, units, cost, proceeds, extra = {}) => ({ asset_class: 'listed_equity', isin: 'INE467B01029', name,
  buy_date: buy, sell_date: sell, units, cost_paise: r(cost), proceeds_paise: r(proceeds), fmv_2018_paise: null, expenses_paise: null, ...extra });
export const PNL = {
  lots: [
    lot('TCS', '2017-03-01', '2025-08-01', 10, 20000, 40000, { fmv_2018_paise: r(30000) }),   // LTCG 10,000 after grandfathering
    lot('INFY', '2025-01-15', '2025-09-15', 20, 30000, 36000),                                // STCG 6,000
    lot('WIPRO', '2025-02-01', '2025-10-01', 50, 25000, 22000),                               // STCL 3,000
  ],
  totals: { stcg_paise: r(3000), ltcg_paise: r(10000), speculative_paise: null },
  checks: [{ name: 'lots add up to the statement totals', ok: true }],
  profile: { header: ['Symbol', 'ISIN', 'Buy date'], sheet: 'Equity' }, warnings: ['intraday section left out'],
};
export const PNL_BAD_TOTALS = { ...structuredClone(PNL), lots: [PNL.lots[1]], totals: { stcg_paise: r(9999), ltcg_paise: null } };

export const FORM16 = {
  tax_year: '2025-26', employer: 'E***', regime: 'new',
  part_a: { tds_quarters: [r(20000), r(20000), r(20000), r(20000)], tds_total_paise: r(80000) },
  part_b: { gross_salary_paise: r(1800000), exempt_allowances: {}, standard_deduction_paise: r(75000), professional_tax_paise: r(2400),
    chapter_via: { '80C': r(150000), '80CCD(2)': 0 }, total_income_paise: r(1725000), tax_on_total_income_paise: r(140400) },
  checks: [{ name: 'Part A equals the sum of quarters', ok: true }, { name: 'components add up', ok: true }],
};
export const FORM16_BAD = { ...structuredClone(FORM16), checks: [{ name: 'components add up', ok: false }] };
/** Checks pass but the worker itself asks for review (e.g. a field it could not read). */
export const FORM16_FLAGGED = { ...structuredClone(FORM16), needs_review: true };

/** A fake invest worker: test files hold a short text key (e.g. "cas-1"); the answer for that key is returned
 * (an Error is thrown instead). Every call is recorded. */
export function fakeInvestWorker(answers = {}) {
  const calls = [];
  const answer = (method) => async (args) => {
    calls.push({ method, ...args });
    const a = answers[readFileSync(args.path, 'utf8')];
    if (a === undefined) throw new WorkerError('no fake answer for this file', 'unsupported_file', 422);
    if (a instanceof Error) throw a;
    return structuredClone(a);
  };
  return { calls, answers, extractCas: answer('cas'), extractTaxPnl: answer('pnl'), extractForm16: answer('form16') };
}
