// Puts the app together: each feature gets what it needs and gives back a router. No logic lives here.
import express from 'express';
import { join } from 'node:path';
import { errorHandler } from './http/errors.js';
import { createWorkerClient, workerBaseUrl } from './worker/client.js';
import { createCategoriser } from './categorise/service.js';
import { categoriseRouter } from './categorise/routes.js';
import { chatRouter } from './chat/routes.js';
import { createChatService } from './chat/service.js';
import { createLlmGate } from './chat/llm-gate.js';
import { createTitleClient } from './chat/title-client.js';
import { createFinanceTools } from './chat/tools/index.js';
import { ROOT } from './config.js';
import { moneyRouter } from './dashboard/routes.js';
import { createDocsFeature } from './docs/index.js';
import { createFeedbackFeature } from './feedback/index.js';
import { localOnly } from './http/security.js';
import { importRouter } from './import/routes.js';
import { investmentsRouter } from './investments/routes.js';
import { createInvestmentsService } from './investments/service.js';
import { todayIst } from './lib/dates.js';
import { mcpRouter } from './mcp/routes.js';
import { createMemoryFeature } from './memory/index.js';
import { createProvidersRepo, seedDefaults } from './providers/repo.js';
import { testProvider } from './providers/test.js';
import { createReportsFeature } from './reports/index.js';
import { settingsRouter } from './settings/routes.js';
import { createRulesService } from './tax/rules.js';
import { taxRouter } from './tax/routes.js';
import { createTaxService } from './tax/service.js';
import { createTaxToolHandlers } from './tax/tools.js';

/** The optional arguments are for tests. A fake worker switches off every feature whose method it doesn't have. */
export function createApp({ db, secrets, cfg, worker = null, tester = testProvider, listModels, urlFetcher = null, titleClient }) {
  const titles = titleClient === undefined && !worker ? createTitleClient() : titleClient ?? null;
  worker ??= createWorkerClient({ baseUrl: workerBaseUrl(cfg) });
  // One clock for every "today". PFA_TODAY pins it for the eval instance.
  const now = cfg.app?.today ? () => Date.parse(`${cfg.app.today}T12:00:00+05:30`) : () => Date.now();
  const uploadsDir = cfg.import?.uploadsDir ?? join(ROOT, 'data', 'uploads');
  const rulesDir = cfg.tax?.rulesDir ?? join(ROOT, 'rules');
  const gate = createLlmGate();   // one model, so a chat goes before background work

  const providers = createProvidersRepo(db, secrets);
  seedDefaults(providers, cfg);
  const categoriser = createCategoriser({ db, cfg, providers, worker, gate });
  const rules = createRulesService({ db, rulesDir });
  const investments = createInvestmentsService({ db, providers, rules, worker, uploadsDir });
  const tax = createTaxService({ db, rules, investments });
  const docs = createDocsFeature({ db, cfg, worker, uploadsDir, fetcher: urlFetcher, now });
  const tools = createFinanceTools({ db, cfg, now, tax: createTaxToolHandlers({ rules, tax, investments, now }), docs: docs.toolHandlers });
  const memory = createMemoryFeature({ db, providers, gate, worker });
  const chat = createChatService({ db, cfg, providers, gate, worker, memory, titleClient: titles, now });
  const reports = createReportsFeature({ db, tools, gate, providers, worker });

  const app = express();
  app.locals = Object.assign(app.locals, { docs, reports });   // main.js starts their background work
  app.disable('x-powered-by');
  app.use(localOnly(cfg));
  app.use(express.json({ limit: '1mb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use(mcpRouter({ tools, contextOptions: { turnPrivacy: chat.turnPrivacy, outsideClientsGetRows: cfg.mcp?.outsideClientsGetRows ?? false } }));

  app.get('/api/today', (_req, res) => res.json({ today: todayIst(now()) }));
  app.use('/api/settings', settingsRouter({ providers, tester, listModels }));
  app.use('/api', importRouter({ db, providers, worker, uploadsDir, onCommitted: categoriser.afterImport }));
  app.use('/api', categoriseRouter({ db, categoriser }));
  app.use('/api', moneyRouter({ db }));
  app.use('/api', taxRouter({ rules, tax, now, onApproved: investments.reclassify }));
  app.use('/api', investmentsRouter({ investments }));
  app.use('/api', docs.router);
  app.use('/api', memory.router);
  app.use('/api', chatRouter({ chat, evidence: tools.evidence }));
  app.use('/api', createFeedbackFeature({ db, cfg }).router);
  app.use('/api', reports.router);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  // no-cache = ask every time, so an updated page never runs with an old stylesheet
  app.use(express.static(join(ROOT, 'web'), { setHeaders: (res) => res.setHeader('cache-control', 'no-cache') }));
  app.use(errorHandler);
  return app;
}
