// Sets losses off against gains: long-term losses only against long-term gains, highest-taxed gains first.

/** buckets: [{ head, rate_pct, term, net_paise }]. slabRatePct: the rate assumed for slab-rate gains. */
export function setOff(buckets, slabRatePct) {
  const rate = (b) => (b.rate_pct === null ? slabRatePct : b.rate_pct);
  const order = (a, b) => (a.head === 'ltcg_112a') - (b.head === 'ltcg_112a') || rate(b) - rate(a);
  const gains = buckets.filter((b) => b.net_paise > 0).map((b) => ({ ...b, after_paise: b.net_paise })).sort(order);
  const steps = [];
  const apply = (term, allowed) => {
    let loss = -buckets.filter((b) => b.term === term && b.net_paise < 0).reduce((a, b) => a + b.net_paise, 0);
    for (const g of gains.filter(allowed)) {
      const used = Math.min(loss, g.after_paise);
      if (!used) continue;
      g.after_paise -= used;
      loss -= used;
      steps.push({ loss: `${term}_term`, against: g.head, rate_pct: g.rate_pct, amount_paise: used });
    }
    return loss;
  };
  const longLeft = apply('long', (g) => g.term === 'long');
  const shortLeft = apply('short', () => true);
  return { gains, steps, carried_forward: { short_term_paise: shortLeft, long_term_paise: longLeft } };
}
