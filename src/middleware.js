/**
 * Request middleware: correlation ids, localhost CORS, an in-memory token
 * bucket, and the ETag helpers used for conditional GETs.
 *
 * A middleware is `{ name, handle(ctx) }`. `handle` returns `true` to continue
 * the chain, or `false` when it has already answered the request.
 */

import { createHash, randomUUID } from 'node:crypto';
import { TooManyRequests } from './errors.js';

const SUPPORTED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/**
 * Accept the client's correlation id, or mint one. The id is echoed back and
 * included in every error envelope.
 *
 * @param {{generator?: () => string, header?: string}} [options]
 */
export function requestId(options = {}) {
  const generator = options.generator ?? (() => randomUUID());
  const header = options.header ?? 'x-request-id';
  return {
    name: 'requestId',
    handle(ctx) {
      const incoming = ctx.req.headers[header];
      const candidate = typeof incoming === 'string' ? incoming.trim() : '';
      ctx.requestId = candidate === '' ? generator() : candidate.slice(0, 128);
      ctx.res.setHeader(header, ctx.requestId);
      return true;
    },
  };
}

/**
 * CORS for browser clients on the developer's machine.
 *
 * Origins are matched against the allowed list (strings or regular
 * expressions). A disallowed origin simply gets no CORS headers, which is what
 * the browser's same-origin policy expects; preflights are answered with 204.
 *
 * @param {{allowedOrigins?: Array<string | RegExp>}} [options]
 */
export function cors(options = {}) {
  const allowedOrigins = options.allowedOrigins ?? [
    /^http:\/\/localhost(:\d+)?$/,
    /^http:\/\/127\.0\.0\.1(:\d+)?$/,
    /^http:\/\/\[::1\](:\d+)?$/,
  ];

  const isAllowed = (origin) =>
    allowedOrigins.some((rule) =>
      rule instanceof RegExp ? rule.test(origin) : rule === origin,
    );

  return {
    name: 'cors',
    handle(ctx) {
      const origin = ctx.req.headers.origin;
      if (typeof origin === 'string' && origin.length > 0) {
        ctx.res.setHeader('vary', 'origin');
        if (isAllowed(origin)) {
          ctx.res.setHeader('access-control-allow-origin', origin);
          ctx.res.setHeader('access-control-allow-methods', SUPPORTED_METHODS.join(', '));
          ctx.res.setHeader(
            'access-control-allow-headers',
            'content-type, if-none-match, x-request-id',
          );
          ctx.res.setHeader(
            'access-control-expose-headers',
            'etag, location, x-request-id, x-ratelimit-remaining',
          );
          ctx.res.setHeader('access-control-max-age', '600');
        }
      }

      if (ctx.method === 'OPTIONS') {
        ctx.res.statusCode = 204;
        ctx.res.end();
        return false;
      }
      return true;
    },
  };
}

/**
 * In-memory token bucket per client address.
 *
 * The bucket holds `capacity` tokens and refills at `refillPerSecond`. Each
 * request spends one token; when the bucket is empty the request is rejected
 * with 429 and a `retry-after` hint.
 *
 * @param {{
 *   capacity?: number,
 *   refillPerSecond?: number,
 *   now?: () => number,
 *   keyOf?: (ctx: object) => string,
 *   maxBuckets?: number,
 * }} [options]
 */
export function rateLimit(options = {}) {
  const capacity = options.capacity ?? 120;
  const refillPerSecond = options.refillPerSecond ?? 30;
  const now = options.now ?? (() => Date.now());
  const maxBuckets = options.maxBuckets ?? 5000;
  const keyOf = options.keyOf ?? ((ctx) => ctx.req.socket?.remoteAddress ?? 'unknown');

  if (capacity < 1) throw new RangeError('capacity must be at least 1');
  if (refillPerSecond <= 0) throw new RangeError('refillPerSecond must be positive');

  /** @type {Map<string, {tokens: number, updatedAt: number}>} */
  const buckets = new Map();

  return {
    name: 'rateLimit',
    /** Current number of tracked clients; handy in tests and metrics. */
    get size() {
      return buckets.size;
    },
    handle(ctx) {
      const key = keyOf(ctx);
      const timestamp = now();
      let bucket = buckets.get(key);
      if (!bucket) {
        if (buckets.size >= maxBuckets) {
          // Drop the least recently seen client instead of growing forever.
          let oldestKey;
          let oldestAt = Infinity;
          for (const [candidate, value] of buckets) {
            if (value.updatedAt < oldestAt) {
              oldestAt = value.updatedAt;
              oldestKey = candidate;
            }
          }
          buckets.delete(oldestKey);
        }
        bucket = { tokens: capacity, updatedAt: timestamp };
      } else {
        const elapsedSeconds = Math.max(0, timestamp - bucket.updatedAt) / 1000;
        bucket.tokens = Math.min(capacity, bucket.tokens + elapsedSeconds * refillPerSecond);
      }
      bucket.updatedAt = timestamp;

      if (bucket.tokens < 1) {
        const retryAfter = Math.max(1, Math.ceil((1 - bucket.tokens) / refillPerSecond));
        buckets.set(key, bucket);
        throw new TooManyRequests('Too many requests, slow down', {
          details: { retryAfter, capacity, refillPerSecond },
        });
      }

      bucket.tokens -= 1;
      buckets.set(key, bucket);
      ctx.res.setHeader('x-ratelimit-remaining', String(Math.floor(bucket.tokens)));
      return true;
    },
  };
}

/**
 * Strong ETag for a JSON payload: a hash of the exact bytes we would send.
 * @param {unknown} body
 * @returns {string}
 */
export function etagFor(body) {
  const digest = createHash('sha1').update(JSON.stringify(body)).digest('base64url');
  return `"${digest}"`;
}

/**
 * Does the request's `if-none-match` header already describe this ETag?
 * Weak comparison is used, so `W/"abc"` matches `"abc"`.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {string} etag
 */
export function isFresh(req, etag) {
  const header = req.headers['if-none-match'];
  if (typeof header !== 'string' || header.trim() === '') return false;
  const normalize = (value) => value.trim().replace(/^W\//, '');
  const wanted = normalize(etag);
  return header.split(',').some((candidate) => {
    const value = candidate.trim();
    return value === '*' || normalize(value) === wanted;
  });
}
