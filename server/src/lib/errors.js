// Every error type the server throws on purpose. http/errors.js turns them into responses.

/** An error with an HTTP answer. extra: more fields for the browser (import_id, details…). */
export class AppError extends Error {
  constructor(message, { status = 400, code, ...extra } = {}) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

/** The request is wrong, and the message says how to fix it. */
export class ValidationError extends AppError {}

/** Already there: the same file, the same document. */
export class ConflictError extends AppError {
  constructor(message, extra) { super(message, { status: 409, ...extra }); }
}

/** The Python worker failed or refused. code: password_protected, worker_unavailable… */
export class WorkerError extends AppError {
  constructor(message, code, status = 502) { super(message, { code, status }); }
}

/** A chat tool can't do what was asked. The message goes back to the model so it can try again. */
export class ToolError extends Error {}
