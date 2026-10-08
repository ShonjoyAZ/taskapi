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

const postJson = (payload) => ({ method: 'POST', ...jsonBody(payload) });

test('health reports status and task count', async (t) => {
  const { baseUrl } = await startApp(t);
  const { response, body } = await call(baseUrl, '/health');

  assert.equal(response.status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.tasks, 0);
  assert.equal(typeof body.uptimeSeconds, 'number');
  assert.ok(response.headers.get('x-request-id'));
});

test('create returns 201, a location header and the stored task', async (t) => {
  const { baseUrl, dataFile } = await startApp(t);
  const { response, body } = await call(baseUrl, '/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': 'client-supplied-id' },
    body: JSON.stringify({ title: 'Write the report', priority: 'high', tags: ['work'] }),
  });

  assert.equal(response.status, 201);
  assert.equal(response.headers.get('location'), '/tasks/1');
  assert.equal(response.headers.get('x-request-id'), 'client-supplied-id');
  assert.equal(body.id, 1);
  assert.equal(body.title, 'Write the report');
  assert.equal(body.description, '');
  assert.equal(body.done, false);
  assert.equal(body.priority, 'high');
  assert.deepEqual(body.tags, ['work']);
  assert.equal(body.dueDate, null);

  const persisted = JSON.parse(readFileSync(dataFile, 'utf8'));
  assert.equal(persisted.tasks.length, 1);
  assert.ok(statSync(dataFile).size > 0);
});

test('read, update with PUT and PATCH, then delete', async (t) => {
  const { baseUrl } = await startApp(t);
  const created = await call(baseUrl, '/tasks', postJson({ title: 'Draft', description: 'v1' }));
  const id = created.body.id;

  const fetched = await call(baseUrl, `/tasks/${id}`);
  assert.equal(fetched.response.status, 200);
  assert.equal(fetched.body.title, 'Draft');

  const replaced = await call(baseUrl, `/tasks/${id}`, {
    method: 'PUT',
    ...jsonBody({ title: 'Final', priority: 'low' }),
  });
  assert.equal(replaced.response.status, 200);
  assert.equal(replaced.body.title, 'Final');
  assert.equal(replaced.body.description, ''); // PUT resets omitted fields
  assert.equal(replaced.body.priority, 'low');
  assert.equal(replaced.body.id, id);

  const patched = await call(baseUrl, `/tasks/${id}`, {
    method: 'PATCH',
    ...jsonBody({ done: true }),
  });
  assert.equal(patched.response.status, 200);
  assert.equal(patched.body.done, true);
  assert.equal(patched.body.title, 'Final');
  assert.ok(patched.body.updatedAt >= replaced.body.updatedAt);

  const removed = await call(baseUrl, `/tasks/${id}`, { method: 'DELETE' });
  assert.equal(removed.response.status, 204);
  assert.equal(removed.text, '');

  const gone = await call(baseUrl, `/tasks/${id}`);
  assert.equal(gone.response.status, 404);
  assert.equal(gone.body.error.code, 'not_found');
});

test('list supports filtering, sorting and pagination', async (t) => {
  const { baseUrl } = await startApp(t);
  for (const payload of [
    { title: 'Alpha', priority: 'low', tags: ['home'] },
    { title: 'Beta', priority: 'high', tags: ['work'], done: true },
    { title: 'Gamma', priority: 'medium', tags: ['work'] },
  ]) {
    const created = await call(baseUrl, '/tasks', postJson(payload));
    assert.equal(created.response.status, 201);
  }

  const all = await call(baseUrl, '/tasks');
  assert.equal(all.response.status, 200);
  assert.equal(all.body.total, 3);
  assert.equal(all.body.limit, 20);
  assert.equal(all.body.items.length, 3);

  const doneOnly = await call(baseUrl, '/tasks?done=true');
  assert.deepEqual(doneOnly.body.items.map((task) => task.title), ['Beta']);

  const highPriority = await call(baseUrl, '/tasks?priority=high');
  assert.deepEqual(highPriority.body.items.map((task) => task.title), ['Beta']);

  const tagged = await call(baseUrl, '/tasks?tag=work&sort=title&order=asc');
  assert.deepEqual(tagged.body.items.map((task) => task.title), ['Beta', 'Gamma']);

  const search = await call(baseUrl, '/tasks?q=alp');
  assert.deepEqual(search.body.items.map((task) => task.title), ['Alpha']);

  const page = await call(baseUrl, '/tasks?limit=1&offset=1&sort=title&order=asc');
  assert.equal(page.body.total, 3);
  assert.deepEqual(page.body.items.map((task) => task.title), ['Beta']);
});

test('list rejects bad query parameters with 400', async (t) => {
  const { baseUrl } = await startApp(t);
  for (const query of ['?sort=password', '?order=up', '?limit=0', '?limit=1000', '?offset=-1', '?done=maybe', '?priority=urgent']) {
    const { response, body } = await call(baseUrl, `/tasks${query}`);
    assert.equal(response.status, 400, `expected 400 for ${query}`);
    assert.equal(body.error.code, 'bad_request');
    assert.match(body.error.message, /Query parameter/);
  }
});

test('conditional GET returns 304 until the resource changes', async (t) => {
  const { baseUrl } = await startApp(t);
  await call(baseUrl, '/tasks', postJson({ title: 'Cache me' }));

  const first = await call(baseUrl, '/tasks/1');
  const etag = first.response.headers.get('etag');
  assert.match(etag, /^"[^"]+"$/);

  const cached = await call(baseUrl, '/tasks/1', { headers: { 'if-none-match': etag } });
  assert.equal(cached.response.status, 304);
  assert.equal(cached.text, '');

  await call(baseUrl, '/tasks/1', { method: 'PATCH', ...jsonBody({ done: true }) });
  const refreshed = await call(baseUrl, '/tasks/1', { headers: { 'if-none-match': etag } });
  assert.equal(refreshed.response.status, 200);
  assert.notEqual(refreshed.response.headers.get('etag'), etag);
});

test('HEAD returns headers without a body', async (t) => {
  const { baseUrl } = await startApp(t);
  await call(baseUrl, '/tasks', postJson({ title: 'Head me' }));

  const head = await call(baseUrl, '/tasks', { method: 'HEAD' });
  assert.equal(head.response.status, 200);
  assert.equal(head.text, '');
  assert.ok(Number(head.response.headers.get('content-length')) > 0);
  assert.ok(head.response.headers.get('etag'));
});

test('request bodies are validated with 400 for shape and 422 for values', async (t) => {
  const { baseUrl } = await startApp(t);
  await call(baseUrl, '/tasks', postJson({ title: 'Existing' }));

  const cases = [
    { payload: {}, status: 400, match: /"title" is required/ },
    { payload: { title: 42 }, status: 400, match: /"title" must be a string/ },
    { payload: { title: '   ' }, status: 422, match: /must not be empty/ },
    { payload: { title: 'x'.repeat(201) }, status: 422, match: /at most 200 characters/ },
    { payload: { title: 'ok', done: 'yes' }, status: 400, match: /"done" must be a boolean/ },
    { payload: { title: 'ok', priority: 'urgent' }, status: 422, match: /must be one of/ },
    { payload: { title: 'ok', tags: 'work' }, status: 400, match: /"tags" must be an array/ },
    { payload: { title: 'ok', tags: [''] }, status: 422, match: /must not be empty/ },
    { payload: { title: 'ok', tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, status: 422, match: /at most 10/ },
    { payload: { title: 'ok', dueDate: '31/12/2026' }, status: 422, match: /ISO-8601/ },
    { payload: { title: 'ok', colour: 'red' }, status: 400, match: /Unknown field\(s\): colour/ },
    { payload: { title: 'existing' }, status: 409, match: /already uses the title/ },
  ];

  for (const { payload, status, match } of cases) {
    const { response, body } = await call(baseUrl, '/tasks', postJson(payload));
    assert.equal(response.status, status, `payload ${JSON.stringify(payload)}`);
    assert.match(body.error.message, match);
    assert.equal(body.error.status, status);
    assert.ok(body.error.requestId);
  }

  const arrayBody = await call(baseUrl, '/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '[1,2,3]',
  });
  assert.equal(arrayBody.response.status, 400);
  assert.match(arrayBody.body.error.message, /must be a JSON object, got array/);

  const malformed = await call(baseUrl, '/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"title": ',
  });
  assert.equal(malformed.response.status, 400);
  assert.match(malformed.body.error.message, /not valid JSON/);

  const missing = await call(baseUrl, '/tasks', { method: 'POST' });
  assert.equal(missing.response.status, 400);
  assert.match(missing.body.error.message, /JSON body is required/);
});

test('PATCH validates the patch itself', async (t) => {
  const { baseUrl } = await startApp(t);
  await call(baseUrl, '/tasks', postJson({ title: 'Patch target' }));

  const empty = await call(baseUrl, '/tasks/1', { method: 'PATCH', ...jsonBody({}) });
  assert.equal(empty.response.status, 400);
  assert.match(empty.body.error.message, /at least one task field/);

  const unknown = await call(baseUrl, '/tasks/1', { method: 'PATCH', ...jsonBody({ owner: 'me' }) });
  assert.equal(unknown.response.status, 400);
  assert.match(unknown.body.error.message, /Unknown field/);

  const badValue = await call(baseUrl, '/tasks/1', { method: 'PATCH', ...jsonBody({ priority: 'ASAP' }) });
  assert.equal(badValue.response.status, 422);

  const wrongType = await call(baseUrl, '/tasks/1', { method: 'PATCH', ...jsonBody({ done: 1 }) });
  assert.equal(wrongType.response.status, 400);
});

test('duplicate titles conflict on create, PUT and PATCH', async (t) => {
  const { baseUrl } = await startApp(t);
  await call(baseUrl, '/tasks', postJson({ title: 'Unique name' }));
  await call(baseUrl, '/tasks', postJson({ title: 'Second task' }));

  const create = await call(baseUrl, '/tasks', postJson({ title: 'unique NAME' }));
  assert.equal(create.response.status, 409);

  const replace = await call(baseUrl, '/tasks/2', {
    method: 'PUT',
    ...jsonBody({ title: 'Unique name' }),
  });
  assert.equal(replace.response.status, 409);

  const patch = await call(baseUrl, '/tasks/2', {
    method: 'PATCH',
    ...jsonBody({ title: 'Unique name' }),
  });
  assert.equal(patch.response.status, 409);

  // Reusing a task's own title is not a conflict.
  const keep = await call(baseUrl, '/tasks/2', {
    method: 'PATCH',
    ...jsonBody({ title: 'Second task', done: true }),
  });
  assert.equal(keep.response.status, 200);
});

test('unknown routes are 404 and wrong methods are 405 with allow', async (t) => {
  const { baseUrl } = await startApp(t);

  const missing = await call(baseUrl, '/nope');
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.error.code, 'not_found');

  const wrongMethod = await call(baseUrl, '/tasks', { method: 'DELETE' });
  assert.equal(wrongMethod.response.status, 405);
  assert.equal(wrongMethod.response.headers.get('allow'), 'GET, POST, HEAD');
  assert.equal(wrongMethod.body.error.code, 'method_not_allowed');
});

test('a non-numeric id is a 400 and an unknown id is a 404', async (t) => {
  const { baseUrl } = await startApp(t);

  const bad = await call(baseUrl, '/tasks/abc');
  assert.equal(bad.response.status, 400);
  assert.match(bad.body.error.message, /positive integer/);

  const missing = await call(baseUrl, '/tasks/999');
  assert.equal(missing.response.status, 404);
});

test('CORS headers are issued for localhost origins only', async (t) => {
  const { baseUrl } = await startApp(t);
  const origin = 'http://localhost:5173';

  const preflight = await call(baseUrl, '/tasks', {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'POST' },
  });
  assert.equal(preflight.response.status, 204);
  assert.equal(preflight.response.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.response.headers.get('access-control-allow-methods'), /PATCH/);
  assert.equal(preflight.response.headers.get('vary'), 'origin');

  const allowed = await call(baseUrl, '/tasks', { headers: { origin } });
  assert.equal(allowed.response.headers.get('access-control-allow-origin'), origin);
  assert.match(allowed.response.headers.get('access-control-expose-headers'), /etag/);

  const denied = await call(baseUrl, '/tasks', { headers: { origin: 'http://evil.example' } });
  assert.equal(denied.response.headers.get('access-control-allow-origin'), null);
  assert.equal(denied.response.status, 200);
});

test('the rate limiter returns 429 with retry-after', async (t) => {
  const frozen = 1_000_000;
  const { baseUrl } = await startApp(t, {
    rateLimit: { capacity: 2, refillPerSecond: 0.001, now: () => frozen },
  });

  const first = await call(baseUrl, '/health');
  assert.equal(first.response.status, 200);
  assert.equal(first.response.headers.get('x-ratelimit-remaining'), '1');

  const second = await call(baseUrl, '/health');
  assert.equal(second.response.status, 200);
  assert.equal(second.response.headers.get('x-ratelimit-remaining'), '0');

  const third = await call(baseUrl, '/health');
  assert.equal(third.response.status, 429);
  assert.equal(third.body.error.code, 'too_many_requests');
  assert.equal(third.response.headers.get('retry-after'), '1000');
});

test('oversized bodies are rejected with 413', async (t) => {
  const { baseUrl } = await startApp(t, { maxBodyBytes: 80 });
  const { response, body } = await call(baseUrl, '/tasks', postJson({ title: 'x'.repeat(200) }));

  assert.equal(response.status, 413);
  assert.equal(body.error.code, 'payload_too_large');
  assert.match(body.error.message, /at most 80 bytes/);
});

test('the server keeps working after an error response', async (t) => {
  const { baseUrl } = await startApp(t);
  await call(baseUrl, '/tasks', postJson({ title: '' }));
  const ok = await call(baseUrl, '/tasks', postJson({ title: 'Still alive' }));
  assert.equal(ok.response.status, 201);
});

test('attachGracefulShutdown installs and removes signal listeners', async (t) => {
  const { app } = await startApp(t);
  const before = process.listenerCount('SIGTERM');
  const detach = attachGracefulShutdown(app.server, {
    signals: ['SIGTERM'],
    logger: silentLogger,
    exit: () => {},
  });

  assert.equal(process.listenerCount('SIGTERM'), before + 1);
  detach();
  assert.equal(process.listenerCount('SIGTERM'), before);
});

test('a second app sees tasks written by the first one', async (t) => {
  const { baseUrl, dataFile } = await startApp(t);
  await call(baseUrl, '/tasks', postJson({ title: 'Handover' }));

  const second = createServer({ dataFile, logger: silentLogger, logRequests: false });
  const { url } = await second.listen({ port: 0 });
  t.after(() => second.close());

  const { response, body } = await call(url, '/tasks');
  assert.equal(response.status, 200);
  assert.equal(body.total, 1);
  assert.equal(body.items[0].title, 'Handover');
});

test('readConfig parses environment overrides and rejects bad values', () => {
  const defaults = readConfig({});
  assert.equal(defaults.port, 3000);
  assert.equal(defaults.host, '127.0.0.1');
  assert.equal(defaults.dataFile, 'data/tasks.json');
  assert.equal(defaults.rateLimit, undefined);

  const custom = readConfig({
    PORT: '0',
    HOST: '0.0.0.0',
    TASKAPI_DATA: '/tmp/tasks.json',
    TASKAPI_RATE_CAPACITY: '5',
    TASKAPI_RATE_REFILL: '0.5',
  });
  assert.deepEqual(custom, {
    port: 0,
    host: '0.0.0.0',
    dataFile: '/tmp/tasks.json',
    rateLimit: { capacity: 5, refillPerSecond: 0.5 },
  });

  assert.throws(() => readConfig({ PORT: 'http' }), RangeError);
  assert.throws(() => readConfig({ PORT: '70000' }), RangeError);
  assert.throws(() => readConfig({ TASKAPI_RATE_CAPACITY: '0' }), RangeError);
  assert.throws(() => readConfig({ TASKAPI_RATE_REFILL: '-2' }), RangeError);
});
