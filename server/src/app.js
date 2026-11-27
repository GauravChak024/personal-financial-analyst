// Puts the app together: each feature gets what it needs and gives back a router. No logic lives here.
import express from 'express';
import { join } from 'node:path';
import { errorHandler } from './http/errors.js';
import { createWorkerClient, workerBaseUrl } from './worker/client.js';
import { createCategoriser } from './categorise/service.js';
import { categoriseRouter } from './categorise/routes.js';
import { ROOT } from './config.js';
import { localOnly } from './http/security.js';
import { importRouter } from './import/routes.js';
import { createProvidersRepo, seedDefaults } from './providers/repo.js';
import { testProvider } from './providers/test.js';
import { settingsRouter } from './settings/routes.js';

/** The optional arguments are for tests. A fake worker switches off every feature whose method it doesn't have. */
export function createApp({ db, secrets, cfg, worker = null, tester = testProvider, listModels }) {
  worker ??= createWorkerClient({ baseUrl: workerBaseUrl(cfg) });
  const uploadsDir = cfg.import?.uploadsDir ?? join(ROOT, 'data', 'uploads');

  const providers = createProvidersRepo(db, secrets);
  seedDefaults(providers, cfg);
  const categoriser = createCategoriser({ db, cfg, providers, worker });

  const app = express();
  app.disable('x-powered-by');
  app.use(localOnly(cfg));
  app.use(express.json({ limit: '1mb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  app.use('/api/settings', settingsRouter({ providers, tester, listModels }));
  app.use('/api', importRouter({ db, providers, worker, uploadsDir, onCommitted: categoriser.afterImport }));
  app.use('/api', categoriseRouter({ db, categoriser }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  // no-cache = ask every time, so an updated page never runs with an old stylesheet
  app.use(express.static(join(ROOT, 'web'), { setHeaders: (res) => res.setHeader('cache-control', 'no-cache') }));
  app.use(errorHandler);
  return app;
}
