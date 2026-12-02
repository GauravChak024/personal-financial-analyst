// The explanation of a result: one step per figure, with the rule behind it.

export function createSteps() {
  const list = [];
  return {
    list,
    /** Record a step and return its amount (paise), so a computation can read as a sequence of steps. */
    add(key, label, paise, rule = null, extra = {}) {
      list.push({ key, label, amount_paise: paise + 0, rule, ...extra });   // + 0: no "-0" in results
      return paise;
    },
  };
}
