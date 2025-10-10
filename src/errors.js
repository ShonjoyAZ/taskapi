/**
 * HTTP error types and the central mapping from an error to a JSON envelope.
 *
 * Every error that reaches a client is an instance of `HttpError`, which
 * carries the status code, a stable machine-readable `code`, an optional
 * `details` payload and any extra response headers (for example `allow` on a
 * 405 or `retry-after` on a 429).
 */

/** Base class for every error this API intentionally returns. */
