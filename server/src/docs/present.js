// Documents and jobs as the browser sees them: no file paths, no hashes.
import { validityOf } from './validity.js';

export function presentJob(j) {
  if (!j) return null;
  const { payload, ...rest } = j;
  const { file_path: _path, ...safePayload } = payload ?? {};
  return { ...rest, payload: safePayload };
}

/** openJob: the document's open job (from openByDocument), if any. today: adds whether the document is in force. */
export function presentDocument(d, openJob = null, today = null) {
  if (!d) return null;
  const { file_path: _path, content_hash: _hash, ...rest } = d;
  return { ...rest, ...(today ? { validity: validityOf(d, today) } : {}), job: openJob ? { id: openJob.id, type: openJob.type, status: openJob.status, progress: openJob.progress } : null };
}
