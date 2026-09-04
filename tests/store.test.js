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

