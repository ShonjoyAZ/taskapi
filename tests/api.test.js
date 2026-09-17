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
