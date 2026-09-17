import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { attachGracefulShutdown, createLogger, createServer, readConfig } from '../src/server.js';

const silentLogger = createLogger({ enabled: false });

/**
 * Boot a server on an ephemeral port with its own data file.
 * The data file and the server are torn down when the test ends.
 */
async function startApp(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'taskapi-api-'));
  const dataFile = join(dir, 'tasks.json');
  const app = createServer({
    dataFile,
    logger: silentLogger,
    logRequests: false,
    ...options,
  });
  const { url, port } = await app.listen({ port: 0, host: '127.0.0.1' });

  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return { app, baseUrl: url, port, dataFile, dir };
}

/** Small fetch wrapper returning status, headers and parsed JSON. */
async function call(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  const text = await response.text();
  let body;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    body = text;
  }
  return { response, body, text };
}

const jsonBody = (payload) => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});

