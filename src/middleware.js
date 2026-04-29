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
