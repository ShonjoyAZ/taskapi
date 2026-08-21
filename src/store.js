/**
 * Task storage with JSON-file persistence.
 *
 * The whole collection lives in memory and is written back after every
 * mutation with an atomic `write temp -> rename` cycle, so a crash mid-write
 * can never leave a half-written data file behind.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const PRIORITIES = Object.freeze(['low', 'medium', 'high']);
export const SORTABLE_FIELDS = Object.freeze([
  'id',
  'title',
  'priority',
  'done',
  'dueDate',
  'createdAt',
  'updatedAt',
]);

const PRIORITY_RANK = { low: 0, medium: 1, high: 2 };
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/**
 * Coerce a task id from a path or query value.
 * @param {unknown} value
 * @returns {number} the id, or NaN when it is not a positive integer
 */
export function parseTaskId(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : NaN;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return NaN;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : NaN;
}

/**
 * Keep the stored document in a predictable shape while loading.
 * @param {unknown} value
 */
function isTaskLike(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    Number.isInteger(value.id) &&
    value.id > 0 &&
    typeof value.title === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

export class TaskStore {
  #writeCount = 0;

  /**
   * @param {{filePath?: string | null, now?: () => string}} [options]
   */
  constructor(options = {}) {
    this.filePath = options.filePath ?? null;
    this.now = options.now ?? (() => new Date().toISOString());
    /** @type {Map<number, object>} */
    this.tasks = new Map();
    this.nextId = 1;
    if (this.filePath) this.load();
  }

  /** Read the data file when it exists. A missing file means an empty store. */
  load() {
    if (!this.filePath || !existsSync(this.filePath)) return this;
    const raw = readFileSync(this.filePath, 'utf8').trim();
    if (raw === '') return this;
    const payload = JSON.parse(raw);
    if (Array.isArray(payload)) {
      // Tolerate a bare array of tasks: it predates the versioned envelope.
      this.nextId = 1;
      for (const task of payload) {
        if (!isTaskLike(task)) throw new Error('data file contains an invalid task');
        this.tasks.set(task.id, task);
        this.nextId = Math.max(this.nextId, task.id + 1);
      }
      return this;
    }
    if (!payload || !Array.isArray(payload.tasks)) {
      throw new Error('data file must contain a "tasks" array');
    }
    for (const task of payload.tasks) {
      if (!isTaskLike(task)) throw new Error('data file contains an invalid task');
      this.tasks.set(task.id, task);
    }
    const highest = Math.max(0, ...this.tasks.keys());
    const declared = Number.isSafeInteger(payload.nextId) ? payload.nextId : 1;
    this.nextId = Math.max(declared, highest + 1);
    return this;
  }

  /**
   * Serialise the store as it is written to disk.
   */
  snapshot() {
    return {
      version: 1,
      nextId: this.nextId,
      tasks: this.all(),
    };
  }

  /** Write the store to disk atomically (write to a temp file, then rename). */
  persist() {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    this.#writeCount += 1;
    const tempPath = `${this.filePath}.${process.pid}.${this.#writeCount}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tempPath, `${JSON.stringify(this.snapshot(), null, 2)}\n`, 'utf8');
      renameSync(tempPath, this.filePath);
    } catch (error) {
      if (existsSync(tempPath)) {
        try {
          unlinkSync(tempPath);
        } catch {
          // The temp file is already gone; nothing else to do.
        }
      }
      throw error;
    }
  }

  /** @returns {object[]} every task, in insertion order */
  all() {
    return [...this.tasks.values()];
  }

  /** @param {number} id */
  get(id) {
    return this.tasks.get(id) ?? null;
  }

  /**
   * Find a task by title, ignoring case and surrounding whitespace.
   * @param {string} title
   * @param {number} [excludeId]
   */
  findByTitle(title, excludeId) {
    const needle = title.trim().toLowerCase();
    for (const task of this.tasks.values()) {
      if (task.id === excludeId) continue;
      if (task.title.trim().toLowerCase() === needle) return task;
    }
    return null;
  }

  /**
   * Insert a task. Fields are assumed to be validated by the caller.
   * @param {{title: string, description?: string, done?: boolean, priority?: string, tags?: string[], dueDate?: string | null}} input
   */
  create(input) {
    const timestamp = this.now();
    const task = {
      id: this.nextId,
      title: input.title,
      description: input.description ?? '',
      done: input.done ?? false,
      priority: input.priority ?? 'medium',
      tags: [...(input.tags ?? [])],
      dueDate: input.dueDate ?? null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.nextId += 1;
    this.tasks.set(task.id, task);
    this.persist();
    return task;
  }

  /**
   * Replace the mutable fields of a task.
   * @param {number} id
   * @param {object} fields
   * @returns {object | null}
   */
  update(id, fields) {
    const existing = this.tasks.get(id);
    if (!existing) return null;
    const updated = {
      ...existing,
      ...fields,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: this.now(),
    };
    if (fields.tags) updated.tags = [...fields.tags];
    this.tasks.set(id, updated);
    this.persist();
    return updated;
  }

  /**
   * Delete a task.
   * @param {number} id
   * @returns {boolean} whether something was removed
   */
  remove(id) {
    const removed = this.tasks.delete(id);
    if (removed) this.persist();
    return removed;
  }

  /** Number of stored tasks. */
  get size() {
    return this.tasks.size;
  }

  /**
   * Filter, sort and paginate the collection.
   *
   * @param {{done?: boolean, priority?: string, tag?: string, q?: string, sort?: string, order?: 'asc'|'desc', limit?: number, offset?: number}} [query]
   * @returns {{items: object[], total: number, limit: number, offset: number}}
   */
  list(query = {}) {
    const {
      done,
      priority,
      tag,
      q,
      sort = 'createdAt',
      order = 'desc',
      limit = DEFAULT_LIMIT,
      offset = 0,
    } = query;

    if (!SORTABLE_FIELDS.includes(sort)) {
      throw new RangeError(`cannot sort by "${sort}"`);
    }
    if (order !== 'asc' && order !== 'desc') {
      throw new RangeError(`order must be "asc" or "desc", got "${order}"`);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new RangeError(`limit must be an integer between 1 and ${MAX_LIMIT}`);
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new RangeError('offset must be a non-negative integer');
    }

    let items = this.all();
    if (typeof done === 'boolean') items = items.filter((task) => task.done === done);
    if (priority) items = items.filter((task) => task.priority === priority);
    if (tag) items = items.filter((task) => task.tags.includes(tag));
    if (q) {
      const needle = q.toLowerCase();
      items = items.filter((task) =>
        `${task.title} ${task.description}`.toLowerCase().includes(needle),
      );
    }

    const direction = order === 'asc' ? 1 : -1;
    items = items
      .map((task, index) => ({ task, index }))
      .sort((left, right) => {
        const comparison = compareTasks(left.task, right.task, sort);
        if (comparison !== 0) return comparison * direction;
        // Stable fallback: equal keys keep their insertion order.
        return left.index - right.index;
      })
      .map(({ task }) => task);

    const total = items.length;
    return {
      items: items.slice(offset, offset + limit),
      total,
      limit,
      offset,
    };
  }
}

/**
 * Compare two tasks on one sortable field.
 * @param {object} left
 * @param {object} right
 * @param {string} field
 */
export function compareTasks(left, right, field) {
  if (field === 'priority') {
    return PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
  }
  if (field === 'done') {
    return Number(left.done) - Number(right.done);
  }
  if (field === 'id') {
    return left.id - right.id;
  }
  if (field === 'dueDate') {
    // Tasks without a due date sort after those that have one.
    if (left.dueDate === right.dueDate) return 0;
    if (left.dueDate === null) return 1;
    if (right.dueDate === null) return -1;
    return left.dueDate < right.dueDate ? -1 : 1;
  }
  const leftValue = String(left[field] ?? '');
  const rightValue = String(right[field] ?? '');
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

export { DEFAULT_LIMIT, MAX_LIMIT };
