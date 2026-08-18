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
