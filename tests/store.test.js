import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { TaskStore, compareTasks, parseTaskId, PRIORITIES, SORTABLE_FIELDS } from '../src/store.js';

/** Fixed clock so timestamps are predictable. */
function clock(start = '2026-01-01T00:00:00.000Z') {
  let tick = 0;
  return () => {
    const base = new Date(start).getTime();
    tick += 1;
    return new Date(base + tick * 1000).toISOString();
  };
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'taskapi-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('create assigns incrementing ids and sensible defaults', () => {
  const store = new TaskStore({ now: clock() });
  const first = store.create({ title: 'First' });
  const second = store.create({ title: 'Second' });

  assert.equal(first.id, 1);
  assert.equal(second.id, 2);
  assert.equal(first.description, '');
  assert.equal(first.done, false);
  assert.equal(first.priority, 'medium');
  assert.deepEqual(first.tags, []);
  assert.equal(first.dueDate, null);
  // A brand new task has identical created/updated timestamps.
  assert.equal(first.createdAt, first.updatedAt);
  assert.equal(store.size, 2);
});

test('create keeps the fields it is given', () => {
  const store = new TaskStore({ now: clock() });
  const task = store.create({
    title: 'Ship it',
    description: 'Cut the release',
    done: true,
    priority: 'high',
    tags: ['release', 'ci'],
    dueDate: '2026-02-01',
  });

  assert.equal(task.description, 'Cut the release');
  assert.equal(task.done, true);
  assert.equal(task.priority, 'high');
  assert.deepEqual(task.tags, ['release', 'ci']);
  assert.equal(task.dueDate, '2026-02-01');
});

test('create copies the tags array instead of aliasing it', () => {
  const store = new TaskStore({ now: clock() });
  const tags = ['a'];
  const task = store.create({ title: 'Aliasing', tags });
  tags.push('b');
  assert.deepEqual(task.tags, ['a']);
});

test('update merges fields and preserves id and createdAt', () => {
  const store = new TaskStore({ now: clock() });
  const created = store.create({ title: 'Draft' });
  const updated = store.update(created.id, { title: 'Final', done: true });

  assert.equal(updated.id, created.id);
  assert.equal(updated.createdAt, created.createdAt);
  assert.equal(updated.title, 'Final');
  assert.equal(updated.done, true);
  assert.ok(updated.updatedAt > created.updatedAt);
});

test('update returns null for an unknown task', () => {
  const store = new TaskStore({ now: clock() });
  assert.equal(store.update(99, { title: 'ghost' }), null);
});

test('remove deletes the task and reports whether anything happened', () => {
  const store = new TaskStore({ now: clock() });
  const task = store.create({ title: 'Temporary' });
  assert.equal(store.remove(task.id), true);
  assert.equal(store.remove(task.id), false);
  assert.equal(store.get(task.id), null);
  assert.equal(store.size, 0);
});

test('findByTitle ignores case and whitespace, and can exclude an id', () => {
  const store = new TaskStore({ now: clock() });
  const task = store.create({ title: 'Write docs' });
  store.create({ title: 'Other' });

  assert.equal(store.findByTitle('  write DOCS ').id, task.id);
  assert.equal(store.findByTitle('Write docs', task.id), null);
  assert.equal(store.findByTitle('missing'), null);
});

test('a second store reads what the first one wrote', (t) => {
  const dir = tempDir(t);
  const filePath = join(dir, 'nested', 'tasks.json');
  const first = new TaskStore({ filePath, now: clock() });
  first.create({ title: 'Persisted', priority: 'high' });
  first.create({ title: 'Also persisted' });

  const second = new TaskStore({ filePath });
  assert.equal(second.size, 2);
  assert.equal(second.get(1).title, 'Persisted');
  // The counter survives so ids never restart and collide.
  assert.equal(second.create({ title: 'Third' }).id, 3);
});

test('persistence writes a versioned document and leaves no temp files', (t) => {
  const dir = tempDir(t);
  const filePath = join(dir, 'tasks.json');
  const store = new TaskStore({ filePath, now: clock() });
  store.create({ title: 'One' });
  store.update(1, { done: true });

  const document = JSON.parse(readFileSync(filePath, 'utf8'));
  assert.equal(document.version, 1);
  assert.equal(document.nextId, 2);
  assert.equal(document.tasks.length, 1);

  const leftovers = readdirSync(dir).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('load accepts an empty file and a bare task array', (t) => {
  const dir = tempDir(t);
  const emptyPath = join(dir, 'empty.json');
  writeFileSync(emptyPath, '\n', 'utf8');
  assert.equal(new TaskStore({ filePath: emptyPath }).size, 0);

  const legacyPath = join(dir, 'legacy.json');
  writeFileSync(
    legacyPath,
    JSON.stringify([
      {
        id: 7,
        title: 'Legacy',
        description: '',
        done: false,
        priority: 'low',
        tags: [],
        dueDate: null,
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
    ]),
    'utf8',
  );
  const legacy = new TaskStore({ filePath: legacyPath });
  assert.equal(legacy.get(7).title, 'Legacy');
  assert.equal(legacy.create({ title: 'After legacy' }).id, 8);
});

test('load rejects a corrupt document', (t) => {
  const dir = tempDir(t);
  const filePath = join(dir, 'broken.json');
  writeFileSync(filePath, JSON.stringify({ nope: true }), 'utf8');
  assert.throws(() => new TaskStore({ filePath }), /tasks/);
});

test('a store without a file never touches the disk', () => {
  const store = new TaskStore({ now: clock() });
  store.create({ title: 'In memory only' });
  assert.equal(store.filePath, null);
  assert.equal(store.size, 1);
});

function seededStore() {
  const store = new TaskStore({ now: clock() });
  store.create({ title: 'Alpha', priority: 'low', tags: ['home'], description: 'paint the fence' });
  store.create({ title: 'Beta', priority: 'high', tags: ['work'], done: true });
  store.create({ title: 'Gamma', priority: 'medium', tags: ['work', 'urgent'] });
  store.create({ title: 'Delta', priority: 'low', tags: [] });
  return store;
}

test('list filters by done, priority, tag and free text', () => {
  const store = seededStore();

  assert.deepEqual(
    store.list({ done: true }).items.map((task) => task.title),
    ['Beta'],
  );
  assert.deepEqual(
    store.list({ priority: 'low' }).items.map((task) => task.title).sort(),
    ['Alpha', 'Delta'],
  );
  assert.deepEqual(
    store.list({ tag: 'work' }).items.map((task) => task.title).sort(),
    ['Beta', 'Gamma'],
  );
  assert.deepEqual(
    store.list({ q: 'FENCE' }).items.map((task) => task.title),
    ['Alpha'],
  );
  assert.equal(store.list({ q: 'nothing matches' }).total, 0);
});

test('list sorts by priority rank rather than alphabetically', () => {
  const store = seededStore();
  const ascending = store.list({ sort: 'priority', order: 'asc' }).items.map((t) => t.priority);
  assert.deepEqual(ascending, ['low', 'low', 'medium', 'high']);
  const descending = store.list({ sort: 'priority', order: 'desc' }).items.map((t) => t.priority);
  assert.deepEqual(descending, ['high', 'medium', 'low', 'low']);
});

test('list sorts by title, id and createdAt in both directions', () => {
  const store = seededStore();

  assert.deepEqual(
    store.list({ sort: 'title', order: 'asc' }).items.map((t) => t.title),
    ['Alpha', 'Beta', 'Delta', 'Gamma'],
  );
  assert.deepEqual(
    store.list({ sort: 'id', order: 'desc' }).items.map((t) => t.id),
    [4, 3, 2, 1],
  );
  const newestFirst = store.list({ sort: 'createdAt', order: 'desc' }).items.map((t) => t.id);
  assert.deepEqual(newestFirst, [4, 3, 2, 1]);
});

test('list sorts tasks without a due date last in both directions', () => {
  const store = new TaskStore({ now: clock() });
  store.create({ title: 'No date' });
  store.create({ title: 'Later', dueDate: '2026-05-01' });
  store.create({ title: 'Sooner', dueDate: '2026-02-01' });

  const ascending = store.list({ sort: 'dueDate', order: 'asc' }).items.map((t) => t.title);
  assert.deepEqual(ascending, ['Sooner', 'Later', 'No date']);
  const descending = store.list({ sort: 'dueDate', order: 'desc' }).items.map((t) => t.title);
  assert.deepEqual(descending, ['No date', 'Later', 'Sooner']);
});

test('list paginates while reporting the unpaginated total', () => {
  const store = seededStore();
  const page = store.list({ limit: 2, offset: 1, sort: 'id', order: 'asc' });

  assert.equal(page.total, 4);
  assert.equal(page.limit, 2);
  assert.equal(page.offset, 1);
  assert.deepEqual(page.items.map((task) => task.id), [2, 3]);

  const beyond = store.list({ limit: 10, offset: 50 });
  assert.equal(beyond.total, 4);
  assert.deepEqual(beyond.items, []);
});

test('list defaults to newest first, twenty per page', () => {
  const store = seededStore();
  const page = store.list();
  assert.equal(page.limit, 20);
  assert.equal(page.offset, 0);
  assert.deepEqual(page.items.map((task) => task.id), [4, 3, 2, 1]);
});

test('list rejects unusable query values', () => {
  const store = seededStore();
  assert.throws(() => store.list({ sort: 'password' }), RangeError);
  assert.throws(() => store.list({ order: 'sideways' }), RangeError);
  assert.throws(() => store.list({ limit: 0 }), RangeError);
  assert.throws(() => store.list({ limit: 101 }), RangeError);
  assert.throws(() => store.list({ limit: 1.5 }), RangeError);
  assert.throws(() => store.list({ offset: -1 }), RangeError);
});

test('parseTaskId accepts positive integers only', () => {
  assert.equal(parseTaskId('1'), 1);
  assert.equal(parseTaskId('  42 '), 42);
  assert.equal(parseTaskId(7), 7);
  for (const value of ['0', '-1', '1.5', 'abc', '', '1e3', null, undefined, 0, -2, 1.5]) {
    assert.ok(Number.isNaN(parseTaskId(value)), `expected NaN for ${JSON.stringify(value)}`);
  }
});

test('compareTasks handles the special-cased fields', () => {
  const a = { id: 1, title: 'a', done: false, priority: 'low', dueDate: null };
  const b = { id: 2, title: 'b', done: true, priority: 'high', dueDate: '2026-01-01' };

  assert.ok(compareTasks(a, b, 'id') < 0);
  assert.ok(compareTasks(a, b, 'priority') < 0);
  assert.ok(compareTasks(a, b, 'done') < 0);
  assert.ok(compareTasks(a, b, 'dueDate') > 0);
  assert.equal(compareTasks(a, { ...a }, 'title'), 0);
});

test('exported vocabulary stays in sync with the API contract', () => {
  assert.deepEqual([...PRIORITIES], ['low', 'medium', 'high']);
  assert.ok(SORTABLE_FIELDS.includes('priority'));
  assert.ok(SORTABLE_FIELDS.includes('createdAt'));
});
