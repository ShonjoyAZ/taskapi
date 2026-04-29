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
