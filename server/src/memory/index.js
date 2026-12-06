// Long-term memory: facts the user confirmed go into every question; new ones are proposed after an answer.
import { createMemoryExtractor } from './extractor.js';
import { createMemoryRepo } from './repo.js';
import { memoryRouter } from './routes.js';

export function createMemoryFeature({ db, providers, gate, worker }) {
  const repo = createMemoryRepo(db);
  const extractor = createMemoryExtractor({ repo, providers, gate, worker });
  return { repo, extractor, router: memoryRouter({ repo, extractor }), forChat: repo.forChat, afterAnswer: extractor.afterAnswer };
}
