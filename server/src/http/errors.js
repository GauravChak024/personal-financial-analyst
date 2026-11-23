// Errors to responses. Anything we didn't throw on purpose is a 500 that says nothing about the inside.
import { AppError, ValidationError } from '../lib/errors.js';

export function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    // A password-protected file is the user's to fix, so it isn't reported as a worker failure.
    const status = err.code === 'password_protected' ? 400 : err.status >= 400 && err.status < 600 ? err.status : 502;
    return res.status(status).json({ error: err.message, ...(err.code ? { code: err.code } : {}), ...err.extra });
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'request too large' });
  console.error(err);
  return res.status(500).json({ error: 'internal error' });
}

/** Pass a result through, or answer 404 when there is none. */
export function found(value, what = 'not found') {
  if (value === null || value === undefined || value === false) throw new AppError(what, { status: 404 });
  return value;
}

/** A positive whole number from the route. */
export function idParam(req, name = 'id') {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n < 1) throw new ValidationError(`bad ${name}`);
  return n;
}

/** A non-empty string from the query, or null. */
export const queryText = (v) => (typeof v === 'string' && v ? v : null);
