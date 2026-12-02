// The capital-gains engine on the fixture packs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, taxYearOf } from '../src/lib/dates.js';
import { calc } from '../src/tax/engine/calc.js';
import { capitalGains, classifyLot, fifoLots } from '../src/tax/gains/index.js';
import { setOff } from '../src/tax/gains/setoff.js';
import { fixturePack } from './tax-fixtures.js';

const packs = { '2024-25': fixturePack('2024-25'), '2025-26': fixturePack('2025-26') };
const packFor = (date) => packs[taxYearOf(date)] ?? null;
const lot = (o) => ({ asset_class: 'listed_equity', isin: 'INE000000001', name: 'ACME', buy_date: '2024-01-10', sell_date: '2024-07-23',
  units: 10, cost_paise: 100000_00, proceeds_paise: 150000_00, expenses_paise: 0, ...o });
const classify = (o) => classifyLot(packFor(o.sell_date ?? '2024-07-23'), lot(o));

test('holding period: more than N calendar months, month ends clamp', () => {
  assert.equal(addMonths('2023-08-31', 6), '2024-02-29');
  assert.equal(addMonths('2024-01-10', 12), '2025-01-10');
  assert.equal(classify({ buy_date: '2023-07-23', sell_date: '2024-07-23' }).term, 'short', 'exactly 12 months is not more than 12');
  assert.equal(classify({ buy_date: '2023-07-23', sell_date: '2024-07-24' }).term, 'long');
});

test('a sale on 22 vs 23 Jul 2024: 15% → 20% short term, 10% → 12.5% long term', () => {
  const s22 = classify({ sell_date: '2024-07-22' }), s23 = classify({ sell_date: '2024-07-23' });
  assert.deepEqual([s22.head, s22.rate_pct, s23.head, s23.rate_pct], ['stcg_111a', 15, 'stcg_111a', 20]);
  const l22 = classify({ buy_date: '2022-01-01', sell_date: '2024-07-22' }), l23 = classify({ buy_date: '2022-01-01', sell_date: '2024-07-23' });
  assert.deepEqual([l22.head, l22.rate_pct, l23.rate_pct], ['ltcg_112a', 10, 12.5]);
  assert.equal(s23.gain_paise, 50000_00);
  assert.match(s23.rule, /^capital_gains\[\d+\]\.stcg$/);
});

test('grandfathering: cost = max(cost, min(FMV 31 Jan 2018, sale value)); unknown FMV is flagged', () => {
  const base = { buy_date: '2017-05-01', sell_date: '2025-06-01', cost_paise: 100_00, proceeds_paise: 200_00 };
  assert.equal(classify({ ...base, fmv_2018_paise: 150_00 }).gain_paise, 50_00);
  assert.equal(classify({ ...base, fmv_2018_paise: 150_00, proceeds_paise: 120_00 }).gain_paise, 0);
  assert.equal(classify({ ...base, fmv_2018_paise: 80_00 }).cost_used_paise, 100_00);
  assert.match(classify(base).note, /FMV on 2018-01-31 unknown/);
});

test('specified MF: units bought on/after the cut-off are always short term at slab; earlier units are debt_mf_other', () => {
  const spec = classify({ asset_class: 'specified_mf', buy_date: '2023-05-01', sell_date: '2025-06-01' });
  assert.deepEqual([spec.asset_class_used, spec.term, spec.head, spec.rate_pct], ['specified_mf', 'short', 'stcg_slab', null]);
  const old = classify({ asset_class: 'specified_mf', buy_date: '2022-05-01', sell_date: '2025-06-01' });
  assert.deepEqual([old.asset_class_used, old.term, old.head, old.rate_pct], ['debt_mf_other', 'long', 'ltcg_other', 12.5]);
  assert.match(classifyLot(null, lot({})).error, /no approved rules pack/);
  assert.match(classify({ asset_class: 'gold', sell_date: '2024-06-01' }).error, /no capital-gains entry for gold/);
});

test('a rule with indexation (pre-23-Jul-2024 non-equity) is flagged for review, never computed', () => {
  const pack = structuredClone(packs['2024-25']);
  pack.capital_gains.push({ asset_class: 'gold', effective: { from: '2024-04-01', to: '2024-07-22' }, long_term_after_months: 36,
    stcg: { section: null, rate_pct: null }, ltcg: { section: '112', rate_pct: 20, indexation: true }, source: 'fx' });
  const r = classifyLot(pack, lot({ asset_class: 'gold', buy_date: '2019-01-01', sell_date: '2024-07-01' }));
  assert.match(r.error, /indexation .*not computed/);
  assert.equal(classifyLot(pack, lot({ asset_class: 'gold', buy_date: '2024-01-01', sell_date: '2024-07-01' })).head, 'stcg_slab',
    'short-term lots under the same entry are still classified');
});

test('set-off: long-term loss only against long-term gains, short-term loss against the highest-taxed gain, 112A last', () => {
  const r = setOff([
    { head: 'stcg_slab', rate_pct: null, term: 'short', net_paise: 300 },
    { head: 'stcg_111a', rate_pct: 20, term: 'short', net_paise: 500 },
    { head: 'stcg_111a', rate_pct: 15, term: 'short', net_paise: -1000 },
    { head: 'ltcg_112a', rate_pct: 12.5, term: 'long', net_paise: 800 },
    { head: 'ltcg_other', rate_pct: 12.5, term: 'long', net_paise: 200 },
    { head: 'ltcg_other', rate_pct: 20, term: 'long', net_paise: -100 },
  ], 30);
  const after = Object.fromEntries(r.gains.map((g) => [`${g.head}@${g.rate_pct}`, g.after_paise]));
  assert.deepEqual(after, { 'stcg_slab@null': 0, 'stcg_111a@20': 0, 'ltcg_other@12.5': 0, 'ltcg_112a@12.5': 800 - 100 });
  assert.deepEqual(r.steps.map((s) => [s.loss, s.against, s.amount_paise]), [
    ['long_term', 'ltcg_other', 100], ['short_term', 'stcg_slab', 300], ['short_term', 'stcg_111a', 500],
    ['short_term', 'ltcg_other', 100], ['short_term', 'ltcg_112a', 100]]);
  assert.deepEqual(r.carried_forward, { short_term_paise: 0, long_term_paise: 0 });
  assert.equal(setOff([{ head: 'ltcg_112a', rate_pct: 12.5, term: 'long', net_paise: -50 },
    { head: 'stcg_111a', rate_pct: 20, term: 'short', net_paise: 40 }], 30).carried_forward.long_term_paise, 50);
});

test('2024-25 year: totals per head and rate go to calc as by_rate; the exemption is reported, applied by calc', () => {
  const lots = [
    lot({ buy_date: '2022-01-01', sell_date: '2024-06-10', proceeds_paise: 200000_00 }),   // LTCG 1,00,000 at 10%
    lot({ buy_date: '2022-01-01', sell_date: '2024-09-10', proceeds_paise: 300000_00 }),   // LTCG 2,00,000 at 12.5%
    lot({ buy_date: '2024-05-01', sell_date: '2024-08-01', proceeds_paise: 80000_00 }),    // STCL 20,000 at 20%
    lot({ sell_date: '2025-05-01' }),                                                      // another year: left out
  ];
  const r = capitalGains(packFor, lots, { taxYear: '2024-25' });
  assert.equal(r.lots.length, 3);
  assert.deepEqual(r.calc_input, { by_rate: [{ head: 'ltcg_112a', rate_pct: 12.5, amount: 180000 }, { head: 'ltcg_112a', rate_pct: 10, amount: 100000 }] },
    'the short-term loss goes against the 12.5% gains first');
  assert.equal(r.exemption_112a.available_paise, 125000_00);
  const tax = calc(packs['2024-25'], { regime: 'new', other_income: { other: 2000000 }, capital_gains: r.calc_input });
  assert.equal(tax.special_tax, (180000 - 125000) * 0.125 + 100000 * 0.10);

  const one = capitalGains(packFor, [lot({ buy_date: '2025-01-01', sell_date: '2025-06-01', proceeds_paise: 90000_00 }),
    lot({ buy_date: '2025-01-01', sell_date: '2025-06-02' })], { taxYear: '2025-26' });
  assert.deepEqual(one.calc_input, { stcg_111a: 40000, ltcg_112a: 0, stcg_slab: 0, ltcg_other: 0 });
  assert.equal(capitalGains(() => null, [lot({})], { taxYear: '2024-25' }).unclassified.length, 1);
});

test('statement check: gains before set-off by term, within ₹1 per lot, with or without grandfathering', () => {
  const lots = [lot({ buy_date: '2025-01-01', sell_date: '2025-06-01' }), lot({ buy_date: '2022-01-01', sell_date: '2025-06-01', proceeds_paise: 90000_00 })];
  const ok = capitalGains(packFor, lots, { taxYear: '2025-26', statementTotals: { stcg_paise: 50000_00 + 150, ltcg_paise: -10000_00 } });
  assert.deepEqual(ok.checks.map((c) => c.ok), [true, true]);
  const bad = capitalGains(packFor, lots, { taxYear: '2025-26', statementTotals: { stcg_paise: 49000_00 } });
  assert.deepEqual(bad.checks.map((c) => [c.name, c.ok]), [['stcg matches the statement', false]]);
  const gf = [lot({ buy_date: '2017-05-01', sell_date: '2025-06-01', cost_paise: 100_00, proceeds_paise: 300_00, fmv_2018_paise: 200_00 })];
  const raw = capitalGains(packFor, gf, { taxYear: '2025-26', statementTotals: { ltcg_paise: 200_00 } }).checks[0];
  assert.deepEqual([raw.ok, raw.basis, raw.engine_paise], [true, 'before grandfathering', 100_00]);
  const asComputed = capitalGains(packFor, gf, { taxYear: '2025-26', statementTotals: { ltcg_paise: 100_00 } }).checks[0];
  assert.equal(asComputed.basis, 'as computed');
});

test('MF FIFO: partial redemptions across lots, stamp duty, STT, exact cost split, open units, oversold warning', () => {
  const t = (date, type, units, amount, extra = {}) => ({ folio: '123/45', scheme: 'Fund A', isin: 'INF000A', asset_class: 'equity_mf',
    date, type, units, amount_paise: amount, nav_2018_01_31: 10, ...extra });
  const { lots, open, warnings } = fifoLots([
    t('2023-01-10', 'redemption', -50, -60000),     // out of order on purpose: sorted by date
    t('2022-01-10', 'purchase', 100.5, 100000),
    t('2022-01-10', 'stamp_duty', null, 5),
    t('2022-06-10', 'purchase', 100, 120000),
    t('2023-01-10', 'stt', null, 1),
    t('2024-02-01', 'switch_out', -100.5, -200000),
    t('2024-02-01', 'other', 3, 0, { raw_type: 'BONUS' }),
  ]);
  assert.deepEqual(lots.map((l) => [l.buy_date, l.sell_date, l.units, l.cost_paise, l.proceeds_paise, l.expenses_paise]), [
    ['2022-01-10', '2023-01-10', 50, 49754, 60000, 1],
    ['2022-01-10', '2024-02-01', 50.5, 50251, 100498, 0],
    ['2022-06-10', '2024-02-01', 50, 60000, 99502, 0],
  ]);
  assert.equal(lots[0].fmv_2018_paise, 50000, 'NAV ₹10 × 50 units');
  assert.equal(lots.reduce((a, l) => a + l.proceeds_paise, 0), 260000);
  assert.deepEqual(open, [{ folio: '123/45', scheme: 'Fund A', isin: 'INF000A', asset_class: 'equity_mf', units: 53, cost_paise: 60000 }]);
  assert.match(warnings.join(), /BONUS of 3 units/);
  const over = fifoLots([t('2024-01-01', 'redemption', -5, -500)]);
  assert.deepEqual([over.lots.length, /no purchase in the statement/.test(over.warnings[0])], [0, true]);
});
