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
export function createServer(options = {}) {
  const store =
    options.store ??
    new TaskStore({ filePath: options.dataFile === undefined ? null : options.dataFile });
  const logger = options.logger ?? createLogger({ enabled: options.logRequests ?? true });
  const router = createRouter();
  const handlers = createHandlers(store);
  const limitBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;

  const middleware = [
    requestId(options.requestId),
    cors(options.cors),
    rateLimit(options.rateLimit),
    ...(options.middleware ?? []),
  ];

  router.get('/health', handlers.health);
  router.get('/tasks', handlers.listTasks);
  router.post('/tasks', handlers.createTask);
  router.get('/tasks/:id', handlers.getTask);
  router.put('/tasks/:id', handlers.replaceTask);
  router.patch('/tasks/:id', handlers.updateTask);
  router.delete('/tasks/:id', handlers.deleteTask);

  const server = createHttpServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      logger.error('request pipeline crashed', { message: error?.message });
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end();
      } else {
        res.destroy();
      }
    });
  });

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  async function handleRequest(req, res) {
    const startedAt = process.hrtime.bigint();
    const state = { requestId: undefined, status: 500 };

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      logger.info('request', {
        requestId: state.requestId,
        method: req.method,
        path: req.url,
        status: res.statusCode,
        durationMs: Number(durationMs.toFixed(3)),
      });
    });

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const ctx = {
      req,
      res,
      method: (req.method ?? 'GET').toUpperCase(),
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      params: {},
      body: undefined,
      store,
      logger,
      requestId: undefined,
    };

    try {
      for (const layer of middleware) {
        const proceed = await layer.handle(ctx);
        state.requestId = ctx.requestId;
        if (!proceed) return;
      }

      const match = router.resolve(ctx.method, ctx.pathname);
      ctx.params = match.params;
      if (BODY_METHODS.has(ctx.method)) {
        ctx.body = await readJsonBody(req, { limitBytes });
      }
      const result = await match.handler(ctx);
      sendResult(ctx, result);
    } catch (error) {
      const response = errorResponse(error, { requestId: ctx.requestId, logger });
      state.status = response.status;
      if (res.headersSent || res.writableEnded) {
        res.destroy();
        return;
      }
      try {
        writeJson(res, response);
      } catch (writeError) {
        logger.error('failed to write error response', { message: writeError?.message });
        res.destroy();
      }
    }
  }

  /**
   * @param {{port?: number, host?: string}} [listenOptions]
   * @returns {Promise<{port: number, host: string, url: string}>}
   */
  function listen(listenOptions = {}) {
    const port = listenOptions.port ?? DEFAULT_PORT;
    const host = listenOptions.host ?? DEFAULT_HOST;
    return new Promise((resolvePromise, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        const address = server.address();
        const boundPort = typeof address === 'object' && address ? address.port : port;
        resolvePromise({ port: boundPort, host, url: `http://${host}:${boundPort}` });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  /** Stop accepting connections and wait for the socket to close. */
  function close() {
    return new Promise((resolvePromise, reject) => {
      if (!server.listening) {
        resolvePromise();
        return;
      }
      server.close((error) => (error ? reject(error) : resolvePromise()));
      // Do not wait for keep-alive sockets to time out on their own.
      server.closeIdleConnections?.();
    });
  }

  return { server, store, router, handlers, logger, listen, close, middleware };
}

/**
 * Start the API and return the app plus its bound address.
 *
 * @param {{port?: number, host?: string, dataFile?: string | null} & Parameters<typeof createServer>[0]} [options]
 */
export async function startServer(options = {}) {
  const app = createServer(options);
  const bound = await app.listen({ port: options.port ?? DEFAULT_PORT, host: options.host });
  app.logger.info('taskapi listening', {
    url: bound.url,
    version: API_VERSION,
    dataFile: options.dataFile ?? null,
  });
  return { ...app, ...bound };
}

/**
 * Close the server when the process receives a termination signal.
 *
 * @param {import('node:http').Server} server
 * @param {{
 *   signals?: string[],
 *   logger?: ReturnType<typeof createLogger>,
 *   timeoutMs?: number,
 *   exit?: (code: number) => void,
 * }} [options]
 * @returns {() => void} detach the signal listeners again
 */
export function attachGracefulShutdown(server, options = {}) {
  const signals = options.signals ?? ['SIGINT', 'SIGTERM'];
  const logger = options.logger ?? createLogger();
  const timeoutMs = options.timeoutMs ?? 5000;
  const exit = options.exit ?? ((code) => process.exit(code));
  let shuttingDown = false;

  const onSignal = (signal) => {
    if (shuttingDown) {
      logger.warn?.('shutdown already in progress', { signal });
      return;
    }
    shuttingDown = true;
    logger.info?.('shutting down', { signal });

    const timer = setTimeout(() => {
      logger.error?.('shutdown timed out, exiting', { timeoutMs });
      exit(1);
    }, timeoutMs);
    timer.unref?.();

    server.close((error) => {
      clearTimeout(timer);
      if (error) {
        logger.error?.('error while closing server', { message: error.message });
        exit(1);
        return;
      }
      logger.info?.('server closed');
      exit(0);
    });
    server.closeIdleConnections?.();
  };

  for (const signal of signals) process.on(signal, onSignal);
  return () => {
    for (const signal of signals) process.off(signal, onSignal);
  };
}

/**
 * Turn environment variables into server options.
 *
 * - `PORT` (default 3000), `HOST` (default 127.0.0.1)
 * - `TASKAPI_DATA` (default `data/tasks.json`)
 * - `TASKAPI_RATE_CAPACITY` and `TASKAPI_RATE_REFILL` for the token bucket
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function readConfig(env = process.env) {
  const port = env.PORT === undefined ? DEFAULT_PORT : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`PORT must be an integer between 0 and 65535, got "${env.PORT}"`);
  }

  const capacity =
    env.TASKAPI_RATE_CAPACITY === undefined ? undefined : Number(env.TASKAPI_RATE_CAPACITY);
  if (capacity !== undefined && (!Number.isInteger(capacity) || capacity < 1)) {
    throw new RangeError(
      `TASKAPI_RATE_CAPACITY must be a positive integer, got "${env.TASKAPI_RATE_CAPACITY}"`,
    );
  }

  const refillPerSecond =
    env.TASKAPI_RATE_REFILL === undefined ? undefined : Number(env.TASKAPI_RATE_REFILL);
  if (
    refillPerSecond !== undefined &&
    (!Number.isFinite(refillPerSecond) || refillPerSecond <= 0)
  ) {
    throw new RangeError(
      `TASKAPI_RATE_REFILL must be a positive number, got "${env.TASKAPI_RATE_REFILL}"`,
    );
  }

  return {
    port,
    host: env.HOST ?? DEFAULT_HOST,
    dataFile: env.TASKAPI_DATA ?? DEFAULT_DATA_FILE,
    rateLimit:
      capacity === undefined && refillPerSecond === undefined
        ? undefined
        : { capacity, refillPerSecond },
  };
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const logger = createLogger();
  let config;
  try {
    config = readConfig();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }

  if (config) {
    const app = createServer({
      dataFile: config.dataFile,
      logger,
      rateLimit: config.rateLimit,
    });
    attachGracefulShutdown(app.server, { logger });

    try {
      const { url } = await app.listen({ port: config.port, host: config.host });
      logger.info('taskapi listening', {
        url,
        version: API_VERSION,
        dataFile: resolve(config.dataFile),
      });
    } catch (error) {
      logger.error('failed to start', { message: error?.message ?? String(error) });
      process.exitCode = 1;
    }
  }
}
