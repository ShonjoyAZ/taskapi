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

