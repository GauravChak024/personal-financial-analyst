// What the model sees of search_docs: how to use it, and that totals never come from documents.
import * as z from 'zod';
import { COLLECTIONS, DOC_TYPES } from './documents-repo.js';

export const DOCS_TOOL_SPECS = {
  search_docs: {
    description: 'Search the user\'s documents for explanations: their own papers (insurance policies, loan and rent ' +
      'agreements, certificates) and saved tax material (ITR instructions, CBDT FAQs and circulars, Act sections, ' +
      'saved web pages). Use it for "what does my policy say about …", "is X covered", "what is the waiting period", ' +
      '"what does section 80D allow". Answer only from results[].text and cite each result\'s citation (title, ' +
      'section, page). If found is false, say it is not in their documents; never guess. Never take money totals or ' +
      'tax amounts from documents: those come from the money and tax tools.',
    shape: {
      query: z.string().min(2).max(500).describe('the question in plain words, e.g. "waiting period for pre-existing diseases"'),
      collections: z.array(z.enum(COLLECTIONS)).min(1).max(3).optional()
        .describe('"personal" = the user\'s own documents, "tax-rules" = saved tax material, "web-cache" = saved web pages; default all'),
      tax_year: z.string().regex(/^\d{4}-\d{2}$/, 'a tax year like 2025-26').optional().describe('only tax material for this year, e.g. 2025-26'),
      as_of: z.string().regex(/^\d{4}(-\d{2}-\d{2})?$/, 'a year like 2024 or a date as YYYY-MM-DD').optional()
        .describe('only when the question is about a past date or year ("what did my 2024 policy cover"): searches the documents valid then; default today'),
      doc_types: z.array(z.enum(DOC_TYPES)).min(1).max(9).optional().describe('only these kinds of document'),
      document_ids: z.array(z.number().int().positive()).min(1).max(20).optional().describe('only these documents (ids from earlier results)'),
      k: z.number().int().min(1).max(10).default(5).describe('how many sections to return (default 5)'),
    },
  },
};
