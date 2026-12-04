// Document search for the chat tool and the Knowledge page. A model without access to rows never sees personal documents.
import { ToolError } from '../lib/errors.js';
import { COLLECTIONS } from './documents-repo.js';
import { leaveOut } from './validity.js';

export const PUBLIC_COLLECTIONS = ['tax-rules', 'web-cache'];
const NOT_FOUND = 'Not found in your documents. Say so plainly; do not guess or answer from general knowledge.';

const citationOf = (r) => [r.title ? `"${r.title}"` : null, r.section_path || null, r.page ? `p. ${r.page}` : null].filter(Boolean).join(', ');

/** One worker result, passed through with the citation fields the agent quotes. */
const resultView = (r) => ({ document_id: r.document_id, title: r.title, collection: r.collection, doc_type: r.doc_type,
  tax_year: r.tax_year ?? null, section_path: r.section_path ?? null, page: r.page ?? null, chunk_id: r.chunk_id ?? null,
  citation: citationOf(r), text: r.text, snippet: r.snippet ?? null, rrf_score: r.rrf_score ?? null, rerank_score: r.rerank_score ?? null });

/** docs: documents repo; worker: docs worker client; today(): the app's date, for which documents are in force. */
export function createDocSearch({ docs, worker, today }) {
  /**
   * publicOnly: leave out personal documents. showWeak: keep results below the threshold, for the Knowledge page.
   * allYears: don't prefer this tax year's texts.
   */
  async function search(args, { publicOnly = false, rewrite = false, showWeak = false, allYears = false } = {}) {
    let collections = args.collections ?? null;
    if (publicOnly) {
      collections = (collections ?? COLLECTIONS).filter((c) => PUBLIC_COLLECTIONS.includes(c));
      if (!collections.length) {
        return { found: false, results: [], note: 'The user\'s personal documents are not shared with this model (it is set to ' +
          'aggregates only). Tax rules and saved web pages can be searched.' };
      }
    }
    const ready = docs.list({ status: 'ready' }).filter((d) => !collections || collections.includes(d.collection));
    if (!ready.length) return { found: false, results: [], note: 'There are no indexed documents to search here yet.' };
    const { outOfDate, otherYears } = leaveOut(ready, args, { today: today(), allYears });
    // Said in every result, so "not found" never hides a policy that lapsed last month.
    const skipped = outOfDate.length ? { not_searched: { why: args.as_of ? `not valid in ${args.as_of}` : 'expired or not yet valid',
      documents: outOfDate.slice(0, 5).map((d) => ({ title: d.title, valid_from: d.valid_from, valid_until: d.valid_until })) } } : {};
    const left = [...outOfDate, ...otherYears].map((d) => d.id);
    if (left.length === ready.length) return { found: false, results: [], ...skipped, note: `${NOT_FOUND} Every document here is out of date for this question; say which, with its dates.` };

    const filters = Object.fromEntries(Object.entries({ collections, tax_year: args.tax_year, doc_types: args.doc_types,
      document_ids: args.document_ids,
      exclude_document_ids: left.length ? left : undefined }).filter(([, v]) => v !== undefined && v !== null));
    let out;
    try {
      out = await worker.retrieve({ query: args.query, filters, k: args.k ?? 5, rewrite });
    } catch (e) {
      throw new ToolError(`document search is not available right now: ${e.message}`);
    }
    if (!out || !Array.isArray(out.results)) throw new ToolError('document search sent an answer this server cannot read');

    // The worker keys documents by Node's id but may send it back as text ("12"): compare as numbers.
    const norm = (r) => (r && typeof r === 'object' ? { ...r, document_id: Number(r.document_id) } : null);
    const raw = out.results.map(norm);
    const wholeRaw = norm(out.whole_document);
    const live = docs.readyIds([...new Set([...raw, wholeRaw].map((r) => r?.document_id).filter(Number.isInteger))]);
    const keep = (r) => !!r && live.has(r.document_id) && (!publicOnly || PUBLIC_COLLECTIONS.includes(r.collection));
    const results = raw.filter(keep).map(resultView);
    // one small document comes back whole (found is true; the model reads it and may still say "not found").
    const whole = keep(wholeRaw) ? { ...wholeRaw, citation: citationOf(wholeRaw) } : null;
    const found = out.found === true && (results.length > 0 || whole !== null);
    // Ranked results below the threshold are noise for the model, even next to a whole document.
    const strong = typeof out.threshold === 'number' ? results.filter((r) => typeof r.rerank_score !== 'number' || r.rerank_score >= out.threshold) : results;
    return {
      found, best_score: out.best_score ?? null, threshold: out.threshold ?? null,
      results: showWeak ? results : found ? (whole ? strong : results) : [],
      ...(found && whole ? { whole_document: whole } : {}),
      ...(out.rewritten_query ? { rewritten_query: out.rewritten_query } : {}),
      timings_ms: out.timings_ms ?? null, ...skipped,
      ...(otherYears.length ? { other_years_left_out: otherYears.length } : {}),
      ...(found ? {} : { note: NOT_FOUND }),
    };
  }

  /** Documents left out as out of date that would have answered the question. */
  async function outOfDateMatches(args, { publicOnly = false } = {}) {
    const ready = docs.list({ status: 'ready' }).filter((d) => (!args.collections || args.collections.includes(d.collection))
      && (!publicOnly || PUBLIC_COLLECTIONS.includes(d.collection)));
    const { outOfDate } = leaveOut(ready, args, { today: today() });
    if (!outOfDate.length) return [];
    const out = await worker.retrieve({ query: args.query, filters: { document_ids: outOfDate.map((d) => d.id) }, k: 5, rewrite: false }).catch(() => null);
    const hits = new Set((out?.results ?? []).filter((r) => typeof r.rerank_score !== 'number' || r.rerank_score >= (out.threshold ?? 0)).map((r) => Number(r.document_id)));
    return outOfDate.filter((d) => hits.has(d.id)).map((d) => ({ title: d.title, valid_from: d.valid_from, valid_until: d.valid_until }));
  }

  return { search, outOfDateMatches };
}
