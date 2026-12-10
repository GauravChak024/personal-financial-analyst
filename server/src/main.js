// Starts the server. Environment variables run a second instance on other data: see config.js.
import { join } from 'node:path';
import { applyEnv, dataDir, loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { keyringSecrets } from './secrets.js';
import { createApp } from './app.js';

const cfg = applyEnv(loadConfig());
const db = openDb(join(dataDir(), 'app.db'));
const app = createApp({ db, secrets: keyringSecrets, cfg });
app.locals.docs.scheduler.start();   // daily URL re-checks, embedding-model check
app.locals.reports.service.resume();   // a year review interrupted by a restart carries on

const server = app.listen(cfg.app.port, cfg.app.host, () => {
  console.log(`Personal Financial Analyst on http://${cfg.app.host}:${cfg.app.port} (data: ${dataDir()})`);
});
const shutdown = () => { app.locals.docs.stop(); server.close(() => { db.close(); process.exit(0); }); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
