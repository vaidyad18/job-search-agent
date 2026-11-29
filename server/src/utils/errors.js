export class AppError extends Error {
  constructor(status, message, { code, details } = {}) {
    super(message);
    this.status = status;
    this.code = code || defaultCode(status);
    this.details = details;
  }
}

function defaultCode(status) {
  return { 400: 'BAD_REQUEST', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 422: 'UNPROCESSABLE', 429: 'RATE_LIMITED' }[status] || 'ERROR';
}

export const badRequest = (msg, opts) => new AppError(400, msg, opts);
export const notFound = (what = 'Resource') => new AppError(404, `${what} not found`);
export const conflict = (msg, opts) => new AppError(409, msg, opts);
export const unprocessable = (msg, opts) => new AppError(422, msg, opts);
