// Matches fund redemptions to purchases, first in first out. Units are counted in thousandths so nothing drifts.

const IN = new Set(['purchase', 'switch_in', 'dividend_reinvest']);
const OUT = new Set(['redemption', 'switch_out']);
const DAY_ORDER = { purchase: 0, switch_in: 0, dividend_reinvest: 0, stamp_duty: 1, other: 2, redemption: 3, switch_out: 3, stt: 4 };

const milli = (units) => Math.round(Math.abs(units ?? 0) * 1000);
const share = (total, part, whole) => Math.round((total * part) / whole);

/** → { lots, open, warnings } */
export function fifoLots(txns) {
  const groups = new Map();
  for (const t of txns) {
    const key = `${t.folio}|${t.isin ?? t.scheme}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const lots = [], open = [], warnings = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date) || DAY_ORDER[a.type] - DAY_ORDER[b.type]);
    const queue = [];             // open purchase lots: { date, units, cost }
    const head = list[0];
    const label = `${head.scheme} (folio ${head.folio})`;
    let sales = [];               // sale lots of the current day, for STT
    for (const t of list) {
      const units = milli(t.units), amount = Math.abs(t.amount_paise ?? 0);
      if (sales.length && sales[0].sell_date !== t.date) sales = [];
      if (IN.has(t.type)) queue.push({ date: t.date, units, cost: amount });
      else if (t.type === 'stamp_duty') {
        const lot = queue.findLast((q) => q.date === t.date) ?? queue.at(-1);
        if (lot) lot.cost += amount; else warnings.push(`${label}: stamp duty on ${t.date} with no purchase`);
      } else if (t.type === 'stt') {
        if (sales.length) sales.at(-1).expenses_paise += amount;
        else warnings.push(`${label}: STT on ${t.date} with no sale`);
      } else if (OUT.has(t.type)) {
        let left = units, proceedsLeft = amount;
        while (left > 0 && queue.length) {
          const lot = queue[0];
          const take = Math.min(left, lot.units);
          const cost = take === lot.units ? lot.cost : share(lot.cost, take, lot.units);
          const proceeds = take === left ? proceedsLeft : share(amount, take, units);
          const fmv = t.nav_2018_01_31 == null ? null : Math.round(t.nav_2018_01_31 * take / 10);   // NAV × units × 100 paise
          const sale = { asset_class: t.asset_class, isin: t.isin ?? null, name: t.scheme, folio: t.folio,
            buy_date: lot.date, sell_date: t.date, units: take / 1000, cost_paise: cost, proceeds_paise: proceeds,
            fmv_2018_paise: fmv, expenses_paise: 0 };
          lots.push(sale);
          sales.push(sale);
          lot.units -= take; lot.cost -= cost; left -= take; proceedsLeft -= proceeds;
          if (!lot.units) queue.shift();
        }
        if (left > 0) warnings.push(`${label}: ${left / 1000} units sold on ${t.date} have no purchase in the statement (history before it?)`);
      } else if (units) {
        // Bonus, gift, reversal…: units change without a sale. Added at zero cost, or taken off the latest lot.
        if (t.units > 0) queue.push({ date: t.date, units, cost: amount });
        else {
          let left = units;
          while (left > 0 && queue.length) {
            const lot = queue.at(-1), take = Math.min(left, lot.units);
            lot.cost -= take === lot.units ? lot.cost : share(lot.cost, take, lot.units);
            lot.units -= take; left -= take;
            if (!lot.units) queue.pop();
          }
        }
        warnings.push(`${label}: ${t.raw_type ?? t.type} of ${t.units} units on ${t.date} (not a sale): check the cost basis`);
      }
    }
    const units = queue.reduce((a, q) => a + q.units, 0);
    if (units) open.push({ folio: head.folio, scheme: head.scheme, isin: head.isin ?? null, asset_class: head.asset_class,
      units: units / 1000, cost_paise: queue.reduce((a, q) => a + q.cost, 0) });
  }
  return { lots, open, warnings };
}
