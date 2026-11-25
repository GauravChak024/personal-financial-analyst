// Paise (whole numbers) → "₹45,210.00" with lakh and crore grouping.

export function formatInr(paise) {
  if (paise === null || paise === undefined) return null;
  const n = Number(paise);
  if (!Number.isSafeInteger(n)) throw new TypeError(`paise must be an integer, got ${paise}`);
  const abs = Math.abs(n);
  const rupees = String(Math.floor(abs / 100));
  const last3 = rupees.slice(-3), rest = rupees.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+$)/g, ',')},${last3}` : last3;
  return `${n < 0 ? '-' : ''}₹${grouped}.${String(abs % 100).padStart(2, '0')}`;
}
