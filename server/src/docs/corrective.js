// When a document search finds nothing good: try other tax years, then a reworded query, then the official texts, and only
// then say "not found".
import { PUBLIC_COLLECTIONS } from './search.js';

const ADD_HINT = ' If this is about tax rules, an official page (incometax.gov.in, incometaxindia.gov.in) saved on the ' +
  'Knowledge page will be searched next time.';

/** An out-of-date document is named in a "not found" only if it would have answered the question. */
export function correctiveSearch(search, outOfDateMatches = async () => []) {
  return async function searchDocs(args, opts = {}) {
    const out = await corrected(args, opts);
    if (out.found || !out.not_searched) return out;
    const { not_searched: skipped, ...rest } = out;
    const documents = await outOfDateMatches(args, opts);
    if (!documents.length) return rest;
    const named = documents.map((d) => `"${d.title}" (valid ${d.valid_from ?? 'earlier'} to ${d.valid_until ?? 'later'})`).join(', ');
    return { ...rest, not_searched: { ...skipped, documents }, note: 'Not found in the documents valid now. ' +
      `An out-of-date one covers it: ${named}. Say "Not found in your current documents", name it with the date it ended, and that the user can ask about that period.` };
  };

  async function corrected(args, { publicOnly = false } = {}) {
    const first = await search(args, { publicOnly });
    // Correct only a real retrieval that came back weak: not a refused one (privacy) or an empty knowledge base.
    if (first.found || typeof first.best_score !== 'number') return first;
    const steps = [{ step: 'search', query: args.query, best_score: first.best_score ?? null }];

    if (first.other_years_left_out) {
      const years = await search(args, { publicOnly, allYears: true });
      steps.push({ step: 'other_years', best_score: years.best_score ?? null });
      if (years.found) return { ...years, corrective: { steps, answered_by: 'other_years' } };
    }
    const rewritten = await search(args, { publicOnly, rewrite: true, allYears: true });
    steps.push({ step: 'rewrite', query: rewritten.rewritten_query ?? null, best_score: rewritten.best_score ?? null });
    if (rewritten.found) return { ...rewritten, corrective: { steps, answered_by: 'rewrite' } };

    const narrow = args.collections && !args.collections.every((c) => PUBLIC_COLLECTIONS.includes(c));
    if (narrow) {
      const widened = { ...args, collections: [...new Set([...args.collections, ...PUBLIC_COLLECTIONS])] };
      const wide = await search(widened, { publicOnly, allYears: true });
      steps.push({ step: 'widen', collections: widened.collections, best_score: wide.best_score ?? null });
      if (wide.found) return { ...wide, corrective: { steps, answered_by: 'widen' } };
    }
    return { ...rewritten, found: false, results: [], corrective: { steps, answered_by: null },
      note: `${rewritten.note ?? first.note}${ADD_HINT}` };
  }
}
