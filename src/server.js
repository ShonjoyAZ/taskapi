/**
 * HTTP server factory: routing, JSON body parsing with a size limit, request
 * logging with durations, conditional GETs and graceful shutdown.
 *
 * Run it directly with `npm start`, or import `createServer()` and drive it
 * from tests on an ephemeral port.
 */

import { createServer as createHttpServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

import pkg from '../package.json' with { type: 'json' };

import { BadRequest, PayloadTooLarge, errorResponse } from './errors.js';
import { createHandlers } from './handlers.js';
import { cors, etagFor, isFresh, rateLimit, requestId } from './middleware.js';
import { createRouter } from './router.js';
import { TaskStore } from './store.js';

export const DEFAULT_PORT = 3000;
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_DATA_FILE = 'data/tasks.json';
export const MAX_BODY_BYTES = 64 * 1024;
export const API_VERSION = pkg.version;

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

/**
 * JSON-lines logger. Set `enabled: false` in tests to keep output clean.
 *
 * @param {{stream?: NodeJS.WritableStream, errorStream?: NodeJS.WritableStream,
 *          now?: () => string, enabled?: boolean}} [options]
 */
export function createLogger(options = {}) {
  const stream = options.stream ?? process.stdout;
  const errorStream = options.errorStream ?? process.stderr;
  const now = options.now ?? (() => new Date().toISOString());
  const enabled = options.enabled ?? true;

  const emit = (target, level, message, fields) => {
    if (!enabled) return;
    target.write(`${JSON.stringify({ time: now(), level, message, ...fields })}\n`);
  };

  return {
    info: (message, fields = {}) => emit(stream, 'info', message, fields),
    warn: (message, fields = {}) => emit(errorStream, 'warn', message, fields),
    error: (message, fields = {}) => emit(errorStream, 'error', message, fields),
  };
}

/**
 * Read and parse a JSON request body, refusing anything above `limitBytes`.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {{limitBytes?: number}} [options]
 * @returns {Promise<unknown>} the parsed body, or undefined when there is none
 */
export async function readJsonBody(req, options = {}) {
  const limitBytes = options.limitBytes ?? MAX_BODY_BYTES;

  // Reject declared-oversized uploads before buffering a single byte.
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limitBytes) {
    throw new PayloadTooLarge(`Request body must be at most ${limitBytes} bytes`);
  }

  const chunks = [];
  let size = 0;
  let overflow = false;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      // Drain the rest so the client gets a real 413 instead of a reset, but
      // never keep the bytes. Past an 8x hard cap the connection is dropped.
      overflow = true;
      chunks.length = 0;
      if (size > limitBytes * 8) {
        req.destroy();
        break;
      }
      continue;
    }
    chunks.push(chunk);
  }

  if (overflow) {
    throw new PayloadTooLarge(`Request body must be at most ${limitBytes} bytes`);
  }
  if (size === 0) return undefined;
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequest('Request body is not valid JSON');
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {{status: number, body?: unknown, headers?: Record<string, string>}} response
 */
function writeJson(res, response) {
  const headers = response.headers ?? {};
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  if (response.body === undefined) {
    res.statusCode = response.status;
    res.end();
    return;
  }
  const payload = Buffer.from(JSON.stringify(response.body));
  res.statusCode = response.status;
  res.setHeader('content-type', headers['content-type'] ?? 'application/json; charset=utf-8');
  res.setHeader('content-length', String(payload.length));
  res.end(payload);
}

/**
 * Send a handler result, adding an ETag and honouring `if-none-match` for GET.
 *
 * @param {object} ctx
 * @param {{status?: number, body?: unknown, headers?: Record<string, string>}} result
 */
export function sendResult(ctx, result) {
  const { status = 200, body, headers = {} } = result ?? {};
  for (const [name, value] of Object.entries(headers)) ctx.res.setHeader(name, value);

  if (body === undefined) {
    ctx.res.statusCode = status;
    ctx.res.end();
    return;
  }

  const tag = etagFor(body);
  if (ctx.method === 'GET' || ctx.method === 'HEAD') {
    ctx.res.setHeader('etag', tag);
    ctx.res.setHeader('cache-control', 'no-cache');
    if (isFresh(ctx.req, tag)) {
      ctx.res.statusCode = 304;
      ctx.res.end();
      return;
    }
  }

  const payload = Buffer.from(JSON.stringify(body));
  ctx.res.statusCode = status;
  ctx.res.setHeader('content-type', 'application/json; charset=utf-8');
  ctx.res.setHeader('content-length', String(payload.length));
  if (ctx.method === 'HEAD') {
    ctx.res.end();
    return;
  }
  ctx.res.end(payload);
}

/**
 * Build the API without listening. Useful for tests and for mounting the
 * server behind something else.
 *
 * @param {{
 *   dataFile?: string | null,
 *   store?: TaskStore,
 *   logger?: object,
 *   logRequests?: boolean,
 *   maxBodyBytes?: number,
 *   middleware?: Array<{name: string, handle: Function}>,
 *   rateLimit?: object,
 *   cors?: object,
 *   requestId?: object,
 * }} [options]
 */
