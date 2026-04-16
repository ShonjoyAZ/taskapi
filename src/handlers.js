/**
 * Request handlers for the task resource.
 *
 * Two failure modes are kept strictly apart:
 *
 * - **400 BadRequest** - the request is malformed: not JSON, not an object,
 *   unknown field, wrong JSON type, missing required field.
 * - **422 ValidationFailed** - the request is well-formed but the values cannot
 *   be used: empty title, title too long, unknown priority, bad date, too many
 *   tags.
 *
 * A duplicate title is a state conflict (409), not a validation failure.
 */

import { BadRequest, Conflict, NotFound, ValidationFailed } from './errors.js';
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  PRIORITIES,
  SORTABLE_FIELDS,
  parseTaskId,
} from './store.js';

export const TASK_FIELDS = Object.freeze([
  'title',
  'description',
  'done',
  'priority',
  'tags',
  'dueDate',
]);

export const MAX_TITLE_LENGTH = 200;
export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 32;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** @param {unknown} value */
function typeName(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Ensure the parsed body is a JSON object.
 * @param {unknown} body
 * @returns {Record<string, unknown>}
 */
export function assertObjectBody(body) {
  if (body === undefined) {
    throw new BadRequest('A JSON body is required for this request');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequest(`Request body must be a JSON object, got ${typeName(body)}`);
  }
  return /** @type {Record<string, unknown>} */ (body);
}

/**
 * Reject fields the API does not know about, so typos fail loudly.
 * @param {Record<string, unknown>} payload
 */
export function assertKnownFields(payload) {
  const unknown = Object.keys(payload).filter((key) => !TASK_FIELDS.includes(key));
  if (unknown.length > 0) {
    throw new BadRequest(`Unknown field(s): ${unknown.join(', ')}`, {
      details: { unknown, allowed: TASK_FIELDS },
    });
  }
}

/** @param {unknown} value @returns {string} */
export function validateTitle(value) {
  if (typeof value !== 'string') {
    throw new BadRequest(`"title" must be a string, got ${typeName(value)}`, {
      details: { field: 'title', expected: 'string' },
    });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationFailed('"title" must not be empty', { details: { field: 'title' } });
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    throw new ValidationFailed(
      `"title" must be at most ${MAX_TITLE_LENGTH} characters (got ${trimmed.length})`,
      { details: { field: 'title', maxLength: MAX_TITLE_LENGTH } },
    );
  }
  return trimmed;
}

/** @param {unknown} value @returns {string} */
export function validateDescription(value) {
  if (typeof value !== 'string') {
    throw new BadRequest(`"description" must be a string, got ${typeName(value)}`, {
      details: { field: 'description', expected: 'string' },
    });
  }
  if (value.length > MAX_DESCRIPTION_LENGTH) {
    throw new ValidationFailed(
      `"description" must be at most ${MAX_DESCRIPTION_LENGTH} characters (got ${value.length})`,
      { details: { field: 'description', maxLength: MAX_DESCRIPTION_LENGTH } },
    );
  }
  return value;
}

/** @param {unknown} value @returns {boolean} */
export function validateDone(value) {
  if (typeof value !== 'boolean') {
    throw new BadRequest(`"done" must be a boolean, got ${typeName(value)}`, {
      details: { field: 'done', expected: 'boolean' },
    });
  }
  return value;
}

/** @param {unknown} value @returns {string} */
export function validatePriority(value) {
  if (typeof value !== 'string') {
    throw new BadRequest(`"priority" must be a string, got ${typeName(value)}`, {
      details: { field: 'priority', expected: 'string' },
    });
  }
  if (!PRIORITIES.includes(value)) {
    throw new ValidationFailed(
      `"priority" must be one of ${PRIORITIES.join(', ')}, got "${value}"`,
      { details: { field: 'priority', allowed: [...PRIORITIES] } },
    );
  }
  return value;
}

/** @param {unknown} value @returns {string[]} */
export function validateTags(value) {
  if (!Array.isArray(value)) {
    throw new BadRequest(`"tags" must be an array of strings, got ${typeName(value)}`, {
      details: { field: 'tags', expected: 'array' },
    });
  }
  if (value.length > MAX_TAGS) {
    throw new ValidationFailed(`"tags" may hold at most ${MAX_TAGS} entries`, {
      details: { field: 'tags', maxItems: MAX_TAGS },
    });
  }
  const tags = [];
  for (const tag of value) {
    if (typeof tag !== 'string') {
      throw new BadRequest(`every "tags" entry must be a string, got ${typeName(tag)}`, {
        details: { field: 'tags', expected: 'string[]' },
      });
    }
    const trimmed = tag.trim();
    if (trimmed.length === 0) {
      throw new ValidationFailed('"tags" entries must not be empty', {
        details: { field: 'tags' },
      });
    }
    if (trimmed.length > MAX_TAG_LENGTH) {
      throw new ValidationFailed(
        `each tag must be at most ${MAX_TAG_LENGTH} characters (got "${trimmed}")`,
        { details: { field: 'tags', maxLength: MAX_TAG_LENGTH } },
      );
    }
    if (!tags.includes(trimmed)) tags.push(trimmed);
  }
  return tags;
}

/** @param {unknown} value @returns {string | null} */
export function validateDueDate(value) {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new BadRequest(`"dueDate" must be an ISO-8601 string or null, got ${typeName(value)}`, {
      details: { field: 'dueDate', expected: 'string|null' },
    });
  }
  if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new ValidationFailed(
      `"dueDate" must be an ISO-8601 date such as "2026-12-31" or "2026-12-31T17:00:00Z", got "${value}"`,
      { details: { field: 'dueDate', format: 'ISO-8601' } },
    );
  }
  return value;
}

/**
 * Validate and normalise a request body for create/replace/patch.
 *
 * @param {unknown} rawBody
 * @param {{mode?: 'create' | 'replace' | 'patch'}} [options]
 * @returns {Record<string, unknown>} only the fields to persist
 */
export function normalizeTaskPayload(rawBody, options = {}) {
  const mode = options.mode ?? 'create';
  const payload = assertObjectBody(rawBody);
  assertKnownFields(payload);

  if (mode !== 'patch' && !Object.hasOwn(payload, 'title')) {
    throw new BadRequest('"title" is required', { details: { field: 'title' } });
  }
  if (mode === 'patch' && Object.keys(payload).length === 0) {
    throw new BadRequest('PATCH body must contain at least one task field', {
      details: { allowed: TASK_FIELDS },
    });
  }

  const normalized = {};
  if (Object.hasOwn(payload, 'title')) normalized.title = validateTitle(payload.title);
  if (Object.hasOwn(payload, 'description')) {
    normalized.description = validateDescription(payload.description);
  }
  if (Object.hasOwn(payload, 'done')) normalized.done = validateDone(payload.done);
  if (Object.hasOwn(payload, 'priority')) normalized.priority = validatePriority(payload.priority);
  if (Object.hasOwn(payload, 'tags')) normalized.tags = validateTags(payload.tags);
  if (Object.hasOwn(payload, 'dueDate')) normalized.dueDate = validateDueDate(payload.dueDate);

  if (mode === 'create' || mode === 'replace') {
    return {
      title: normalized.title,
      description: normalized.description ?? '',
      done: normalized.done ?? false,
      priority: normalized.priority ?? 'medium',
      tags: normalized.tags ?? [],
      dueDate: normalized.dueDate ?? null,
    };
  }
  return normalized;
}

/**
 * Throw 409 when another task already uses this title (case-insensitive).
 * @param {import('./store.js').TaskStore} store
 * @param {string} title
 * @param {number} [excludeId]
 */
export function ensureUniqueTitle(store, title, excludeId) {
  const clash = store.findByTitle(title, excludeId);
  if (clash) {
    throw new Conflict(`Another task already uses the title "${clash.title}"`, {
      details: { field: 'title', conflictingTaskId: clash.id },
    });
  }
}

/** @param {string | undefined} value @param {string} field */
function parseBooleanQuery(value, field) {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new BadRequest(`Query parameter "${field}" must be "true" or "false", got "${value}"`, {
    details: { parameter: field, received: value },
  });
}

/** @param {string | undefined} value @param {string} field */
function parseIntegerQuery(value, field, { min, max = Number.MAX_SAFE_INTEGER, fallback }) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) {
    throw new BadRequest(`Query parameter "${field}" must be a non-negative integer`, {
      details: { parameter: field, received: value },
    });
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new BadRequest(`Query parameter "${field}" must be between ${min} and ${max}`, {
      details: { parameter: field, min, max, received: value },
    });
  }
  return parsed;
}

/** @param {object} ctx */
function requireTaskId(ctx) {
  const id = parseTaskId(ctx.params.id);
  if (Number.isNaN(id)) {
    throw new BadRequest(`Task id must be a positive integer, got "${ctx.params.id}"`, {
      details: { parameter: 'id', received: ctx.params.id },
    });
  }
  return id;
}

/**
 * Build the handler map bound to a store.
 * @param {import('./store.js').TaskStore} store
 */
export function createHandlers(store) {
  /** @param {object} ctx */
  function listTasks(ctx) {
    const { query } = ctx;
    const done = parseBooleanQuery(query.done, 'done');
    const limit = parseIntegerQuery(query.limit, 'limit', {
      min: 1,
      max: MAX_LIMIT,
      fallback: DEFAULT_LIMIT,
    });
    const offset = parseIntegerQuery(query.offset, 'offset', { min: 0, fallback: 0 });

    const sort = query.sort ?? 'createdAt';
    if (!SORTABLE_FIELDS.includes(sort)) {
      throw new BadRequest(
        `Query parameter "sort" must be one of ${SORTABLE_FIELDS.join(', ')}, got "${sort}"`,
        { details: { parameter: 'sort', allowed: [...SORTABLE_FIELDS] } },
      );
    }
    const order = query.order ?? 'desc';
    if (order !== 'asc' && order !== 'desc') {
      throw new BadRequest(`Query parameter "order" must be "asc" or "desc", got "${order}"`, {
        details: { parameter: 'order', allowed: ['asc', 'desc'] },
      });
    }
    const priority = query.priority;
    if (priority !== undefined && !PRIORITIES.includes(priority)) {
      throw new BadRequest(
        `Query parameter "priority" must be one of ${PRIORITIES.join(', ')}, got "${priority}"`,
        { details: { parameter: 'priority', allowed: [...PRIORITIES] } },
      );
    }
    const tag = query.tag;
    if (tag !== undefined && tag.trim() === '') {
      throw new BadRequest('Query parameter "tag" must not be empty', {
        details: { parameter: 'tag' },
      });
    }

    return {
      status: 200,
      body: store.list({
        done,
        priority,
        tag,
        q: query.q,
        sort,
        order,
        limit,
        offset,
      }),
    };
  }

  /** @param {object} ctx */
  function createTask(ctx) {
    const fields = normalizeTaskPayload(ctx.body, { mode: 'create' });
    ensureUniqueTitle(store, fields.title);
    const task = store.create(fields);
    return { status: 201, body: task, headers: { location: `/tasks/${task.id}` } };
  }

  /** @param {object} ctx */
  function getTask(ctx) {
    const id = requireTaskId(ctx);
    const task = store.get(id);
    if (!task) throw new NotFound(`Task ${id} not found`);
    return { status: 200, body: task };
  }

  /** @param {object} ctx */
  function replaceTask(ctx) {
    const id = requireTaskId(ctx);
    if (!store.get(id)) throw new NotFound(`Task ${id} not found`);
    const fields = normalizeTaskPayload(ctx.body, { mode: 'replace' });
    ensureUniqueTitle(store, fields.title, id);
    return { status: 200, body: store.update(id, fields) };
  }

  /** @param {object} ctx */
  function updateTask(ctx) {
    const id = requireTaskId(ctx);
    if (!store.get(id)) throw new NotFound(`Task ${id} not found`);
    const fields = normalizeTaskPayload(ctx.body, { mode: 'patch' });
    if (fields.title !== undefined) ensureUniqueTitle(store, fields.title, id);
    return { status: 200, body: store.update(id, fields) };
  }

  /** @param {object} ctx */
  function deleteTask(ctx) {
    const id = requireTaskId(ctx);
    if (!store.remove(id)) throw new NotFound(`Task ${id} not found`);
    return { status: 204 };
  }

  /** Liveness probe with a couple of useful numbers. */
  function health() {
    return {
      status: 200,
      body: {
        status: 'ok',
        tasks: store.size,
        uptimeSeconds: Number(process.uptime().toFixed(3)),
      },
    };
  }

  return { listTasks, createTask, getTask, replaceTask, updateTask, deleteTask, health };
}
