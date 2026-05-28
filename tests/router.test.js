import test from 'node:test';
import assert from 'node:assert/strict';

import { createRouter, compilePattern, normalizePath } from '../src/router.js';
import { BadRequest, MethodNotAllowed, NotFound } from '../src/errors.js';

function buildRouter() {
  const router = createRouter();
  const handler = (name) => () => ({ status: 200, body: { handler: name } });
  router.get('/health', handler('health'));
  router.get('/tasks', handler('list'));
  router.post('/tasks', handler('create'));
  router.get('/tasks/:id', handler('show'));
  router.put('/tasks/:id', handler('replace'));
  router.patch('/tasks/:id', handler('update'));
  router.delete('/tasks/:id', handler('delete'));
  return router;
}

test('compilePattern separates literals from parameters', () => {
  assert.deepEqual(compilePattern('/tasks/:id'), [{ literal: 'tasks' }, { param: 'id' }]);
  assert.deepEqual(compilePattern('/tasks/:id/comments/:commentId'), [
    { literal: 'tasks' },
    { param: 'id' },
    { literal: 'comments' },
    { param: 'commentId' },
  ]);
  assert.deepEqual(compilePattern('/'), []);
});

test('compilePattern rejects bad patterns', () => {
  assert.throws(() => compilePattern('tasks'), TypeError);
  assert.throws(() => compilePattern(42), TypeError);
});

test('normalizePath trims trailing slashes and keeps the root', () => {
  assert.equal(normalizePath('/tasks/'), '/tasks');
  assert.equal(normalizePath('/tasks///'), '/tasks');
  assert.equal(normalizePath('/'), '/');
  assert.equal(normalizePath('tasks'), '/tasks');
});

test('a literal route matches exactly', () => {
  const router = buildRouter();
  const match = router.resolve('GET', '/health');
  assert.deepEqual(match.params, {});
  assert.equal(match.route.pattern, '/health');
});

test('parameters are captured and decoded', () => {
  const router = buildRouter();
  const match = router.resolve('GET', '/tasks/42');
  assert.deepEqual(match.params, { id: '42' });
  assert.equal(match.route.method, 'GET');

  const encoded = router.resolve('GET', '/tasks/a%20b');
  assert.deepEqual(encoded.params, { id: 'a b' });
});

test('malformed percent-encoding is a 400', () => {
  const router = buildRouter();
  assert.throws(() => router.resolve('GET', '/tasks/%E0%A4%A'), BadRequest);
});

test('trailing slashes still match', () => {
  const router = buildRouter();
  assert.deepEqual(router.resolve('GET', '/tasks/7/').params, { id: '7' });
});

test('unknown paths are 404 with the method and path in the message', () => {
  const router = buildRouter();
  assert.throws(
    () => router.resolve('GET', '/nope'),
    (error) => error instanceof NotFound && error.message.includes('GET /nope'),
  );
});

test('the wrong method is 405 and advertises what is allowed', () => {
  const router = buildRouter();
  assert.throws(
    () => router.resolve('DELETE', '/tasks'),
    (error) => {
      assert.ok(error instanceof MethodNotAllowed);
      assert.equal(error.status, 405);
      // GET implies HEAD, so both are advertised for /tasks.
      assert.equal(error.headers.allow, 'GET, POST, HEAD');
      assert.deepEqual(error.details.allowed, ['GET', 'POST', 'HEAD']);
      return true;
    },
  );
});

test('HEAD reuses the GET route and adds itself to the allow list', () => {
  const router = buildRouter();
  const match = router.resolve('HEAD', '/tasks');
  assert.equal(match.handler, router.resolve('GET', '/tasks').handler);

  assert.throws(
    () => router.resolve('POST', '/health'),
    (error) => {
      assert.deepEqual(error.details.allowed, ['GET', 'HEAD']);
      assert.equal(error.headers.allow, 'GET, HEAD');
      return true;
    },
  );
});

test('methods are case-insensitive', () => {
  const router = buildRouter();
  assert.equal(router.resolve('get', '/tasks').route.method, 'GET');
});

test('handlers can be registered fluently and listed', () => {
  const router = createRouter();
  router.get('/a', () => ({})).post('/b', () => ({}));
  assert.deepEqual(router.routes(), [
    { method: 'GET', pattern: '/a' },
    { method: 'POST', pattern: '/b' },
  ]);
});

test('registration validates handlers and duplicate parameters', () => {
  const router = createRouter();
  assert.throws(() => router.get('/x', 'not a function'), TypeError);
  assert.throws(() => router.add('GET', '/y/:id/:id', () => ({})), /duplicate parameter/);
});

test('a route with a parameter does not swallow extra segments', () => {
  const router = buildRouter();
  assert.throws(() => router.resolve('GET', '/tasks/1/extra'), NotFound);
});
