// Year-review reports. main.js calls service.resume() so a report cut off by a restart carries on.
import { createReportsRepo } from './repo.js';
import { reportsRouter } from './routes.js';
import { createReportService } from './service.js';

export function createReportsFeature({ db, tools, gate, providers, worker }) {
  const repo = createReportsRepo(db);
  const service = createReportService({ repo, tools, gate, providers, worker });
  return { repo, service, router: reportsRouter({ repo, service }) };
}
