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
