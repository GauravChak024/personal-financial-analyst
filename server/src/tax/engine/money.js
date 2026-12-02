// Rupees, paise and the law's rounding to the nearest ten rupees.

export const toPaise = (rupees) => Math.round(Number(rupees) * 100);
export const toRupees = (paise) => paise / 100;

/** ratePct percent of an amount in paise, rounded to the nearest paisa. */
export const pctOf = (paise, ratePct) => Math.round((paise * ratePct) / 100);

/** Round paise to the nearest multiple of `unitRupees` rupees, paise ignored first (288A / 288B). */
export function roundToMultiple(paise, unitRupees) {
  const sign = paise < 0 ? -1 : 1;
  const rupees = Math.floor(Math.abs(paise) / 100);
  const rest = rupees % unitRupees;
  const rounded = rupees - rest + (rest * 2 >= unitRupees ? unitRupees : 0);
  return sign * rounded * 100;
}

export const sum = (list) => list.reduce((a, b) => a + b, 0);
