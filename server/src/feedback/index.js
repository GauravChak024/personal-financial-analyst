// Feedback on answers, and the eval cases made from it.
import { isAbsolute, join } from 'node:path';
import { ROOT } from '../config.js';
import { createCaseFile } from './cases.js';
import { createFeedbackRepo } from './repo.js';
import { feedbackRouter } from './routes.js';

export function createFeedbackFeature({ db, cfg }) {
  const file = cfg.feedback?.casesFile ?? 'evals/chat/feedback_cases.jsonl';
  const caseFile = createCaseFile(isAbsolute(file) ? file : join(ROOT, file));
  const repo = createFeedbackRepo(db, caseFile);
  return { repo, caseFile, router: feedbackRouter({ repo }) };
}
