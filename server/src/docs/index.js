// The knowledge base: upload or fetch documents, index them in the background, search them.
import { join } from 'node:path';
import { todayIst } from '../lib/dates.js';
import { correctiveSearch } from './corrective.js';
import { ragRouter } from './rag-routes.js';
import { documentsRouter } from './routes.js';
import { createDocsScheduler } from './scheduler.js';
import { createDocSearch } from './search.js';
import { createDocumentsService } from './service.js';
import { createUrlFetcher } from './url-fetch.js';
import { createUrlService, recheckHandler, urlsRouter } from './urls.js';

export function createDocsFeature({ db, cfg, worker, uploadsDir, fetcher = null, now = () => Date.now(), log = console }) {
  const { url = {}, jobs, maxUploadMb = 25, recheckHours = 24 } = cfg.rag ?? {};
  const today = () => todayIst(now());
  const urlFetcher = fetcher ?? createUrlFetcher({ maxBytes: (url.maxMb ?? 10) * 1024 * 1024, timeoutMs: url.timeoutMs ?? 20_000, maxRedirects: url.maxRedirects ?? 5 });
  const documents = createDocumentsService({ db, worker, storageDir: join(uploadsDir, 'docs'), jobs, recheckHandler: recheckHandler({ fetcher: urlFetcher }), log });
  const scheduler = createDocsScheduler({ documents, worker, recheckHours, log });
  const search = createDocSearch({ docs: documents.docs, worker, today });
  const searchDocs = correctiveSearch(search.search, search.outOfDateMatches);
  documents.start();   // carry on with jobs left from the last run

  return {
    documents, scheduler, search, fetcher: urlFetcher,
    toolHandlers: { search_docs: (args, ctx = {}) => searchDocs(args, { publicOnly: ctx.rowsAllowed === false }) },
    router: documentsRouter({ documents, maxUploadMb, today, extra: [urlsRouter({ urls: createUrlService({ documents, fetcher: urlFetcher }) }),
      ragRouter({ documents, worker, scheduler, search })] }),
    stop: () => { scheduler.stop(); documents.stop(); },
  };
}
