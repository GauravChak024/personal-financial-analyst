export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** How unusual x is, in a way one earlier outlier can't skew (Iglewicz–Hoaglin). null when the values never vary. */
export function robustZ(x, values) {
  const med = median(values);
  const mad = median(values.map((v) => Math.abs(v - med)));
  if (mad > 0) return (0.6745 * (x - med)) / mad;
  const meanAd = values.reduce((s, v) => s + Math.abs(v - med), 0) / values.length;   // over half are equal
  return meanAd > 0 ? (x - med) / (1.2533 * meanAd) : null;
}
