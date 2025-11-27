/**
 * HTTP error types and the central mapping from an error to a JSON envelope.
 *
 * Every error that reaches a client is an instance of `HttpError`, which
 * carries the status code, a stable machine-readable `code`, an optional
 * `details` payload and any extra response headers (for example `allow` on a
 * 405 or `retry-after` on a 429).
 */

/** Base class for every error this API intentionally returns. */
export class HttpError extends Error {
  #code;
  #details;

  /**
   * @param {number} status HTTP status code.
   * @param {string} code Stable string identifier for clients.
   * @param {string} message Human-readable explanation.
   * @param {{details?: unknown, headers?: Record<string, string>, cause?: unknown}} [options]
   */
  constructor(status, code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.status = status;
    this.headers = { ...(options.headers ?? {}) };
    this.#code = code;
    this.#details = options.details;
  }

  get code() {
    return this.#code;
  }

  get details() {
    return this.#details;
  }

  /**
   * Render the error as the API's error envelope.
   * @param {string} [requestId]
   */
  toEnvelope(requestId) {
    const error = {
      code: this.#code,
      message: this.message,
      status: this.status,
    };
    if (this.#details !== undefined) error.details = this.#details;
    if (requestId) error.requestId = requestId;
    return { error };
  }
}

/** 400 - the request is syntactically wrong (bad JSON, wrong types, unknown field). */
export class BadRequest extends HttpError {
  constructor(message, options = {}) {
    super(400, 'bad_request', message, options);
  }
}

/** 404 - no route or no task with that id. */
export class NotFound extends HttpError {
  constructor(message = 'Resource not found', options = {}) {
    super(404, 'not_found', message, options);
  }
}

/** 405 - the path exists but not for this HTTP method. */
export class MethodNotAllowed extends HttpError {
  constructor(message, options = {}) {
    const allowed = options.details?.allowed ?? [];
    super(405, 'method_not_allowed', message, {
      ...options,
      headers: { allow: allowed.join(', '), ...(options.headers ?? {}) },
    });
  }
}

/** 409 - the request conflicts with existing state (duplicate title). */
export class Conflict extends HttpError {
  constructor(message, options = {}) {
    super(409, 'conflict', message, options);
  }
}

/** 413 - the request body is larger than the configured limit. */
export class PayloadTooLarge extends HttpError {
  constructor(message = 'Request body is too large', options = {}) {
    super(413, 'payload_too_large', message, options);
  }
}

/** 422 - the body parses and has the right types, but the values are not usable. */
export class ValidationFailed extends HttpError {
  constructor(message, options = {}) {
    super(422, 'validation_failed', message, options);
  }
}

/** 429 - the caller exceeded its token bucket. */
export class TooManyRequests extends HttpError {
  constructor(message = 'Rate limit exceeded', options = {}) {
    const retryAfter = Number(options.details?.retryAfter ?? 1);
    super(429, 'too_many_requests', message, {
      ...options,
      headers: { 'retry-after': String(retryAfter), ...(options.headers ?? {}) },
    });
  }
}

/**
 * Central error handler: turn anything thrown during a request into a
 * `{ status, body, headers }` response description.
 *
 * Unknown errors are logged and reported as a generic 500 so internals never
 * leak to clients.
 *
 * @param {unknown} error
 * @param {{requestId?: string, logger?: {error: Function}}} [context]
 */
export function errorResponse(error, context = {}) {
  const { requestId, logger } = context;

  if (error instanceof HttpError) {
    return {
      status: error.status,
      body: error.toEnvelope(requestId),
      headers: { 'content-type': 'application/json; charset=utf-8', ...error.headers },
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  logger?.error?.('unhandled error', { requestId, message, stack: error?.stack });
  return {
    status: 500,
    body: {
      error: {
        code: 'internal_error',
        message: 'Unexpected server error',
        status: 500,
        ...(requestId ? { requestId } : {}),
      },
    },
    headers: { 'content-type': 'application/json; charset=utf-8' },
  };
}
