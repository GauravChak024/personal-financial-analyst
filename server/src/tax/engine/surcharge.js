// Surcharge on high incomes, with its cap on gains and dividends and its marginal relief.
import { SPECIAL_HEADS } from '../pack-schema.js';
import { pctOf, toPaise } from './money.js';

/** Surcharge at one rate on a taxBeforeSurcharge() result. A rebate (only near its limit, far below any band) comes off slab tax. */
function amountAt(regime, ratePct, b) {
  if (!ratePct) return 0;
  const capped = new Set(regime.surcharge_special_incomes ?? SPECIAL_HEADS);
  const capRate = Math.min(ratePct, regime.surcharge_cap_pct_special);
  const dividendTax = capped.has('dividends') ? b.dividendTax : 0;
  let full = Math.max(0, b.slab.tax - dividendTax - b.rebate.rebate - b.rebate.relief), low = dividendTax;
  for (const i of b.special.items) if (capped.has(i.head)) low += i.tax; else full += i.tax;
  return pctOf(full, ratePct) + pctOf(low, capRate);
}

/** taxAt(threshold): the same tax with income cut to the threshold, for marginal relief. */
export function surcharge(regime, at, base, taxAt) {
  const idx = regime.surcharge.findLastIndex((b) => base.ti > toPaise(b.above));
  if (idx < 0) return { rate_pct: 0, amount: 0, relief: 0, threshold: null, rule: null };
  const band = regime.surcharge[idx];
  const amount = amountAt(regime, band.rate_pct, base);
  let relief = 0;
  const threshold = toPaise(band.above);
  if (regime.surcharge_marginal_relief) {
    const atT = taxAt(threshold);
    const prevRate = idx > 0 ? regime.surcharge[idx - 1].rate_pct : 0;
    const ceiling = atT.tax + amountAt(regime, prevRate, atT) + (base.ti - threshold);
    relief = Math.min(amount, Math.max(0, base.tax + amount - ceiling));
  }
  return { rate_pct: band.rate_pct, amount, relief, threshold, rule: `${at}.surcharge[${idx}]` };
}
