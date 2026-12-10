// Money and rising prices. Pure functions, rupees and yearly percentages.

/** What something costing `amount` today costs after `years`. */
export const futureCost = (amount, inflationPct, years) => amount * (1 + inflationPct / 100) ** years;

/** What `amount` received (or still held as cash) after `years` buys, in today's money. */
export const todaysWorth = (amount, inflationPct, years) => amount / (1 + inflationPct / 100) ** years;

/** The return left after inflation: (1 + return) ÷ (1 + inflation) − 1, not the plain difference. */
export const realReturnPct = (returnPct, inflationPct) => ((1 + returnPct / 100) / (1 + inflationPct / 100) - 1) * 100;
