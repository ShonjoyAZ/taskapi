# taskapi

A task REST API in plain Node.js: no framework, no database, no dependencies.

[![node](https://img.shields.io/badge/node-%3E%3D22-339933)](https://nodejs.org/)
[![dependencies](https://img.shields.io/badge/runtime_deps-0-brightgreen)](package.json)
[![tests](https://img.shields.io/badge/tests-55%20passing-brightgreen)](tests)
[![openapi](https://img.shields.io/badge/openapi-3.1-blue)](openapi.yaml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

`taskapi` is a complete CRUD service written against `node:http`, `node:fs` and
`node:crypto` only. It is meant to be read: a small pattern router, a JSON-file
store with atomic writes, request logging with durations, ETags, a token bucket
and a central error envelope - about 1,650 lines of source (JSDoc
included) and 860 lines of tests.

## Features

- **CRUD + PATCH** for tasks, with auto-incrementing ids that survive restarts.
- **Validation with two failure modes**: 400 for malformed requests, 422 for
  well-formed but unusable values, 409 for duplicate titles.
- **Atomic persistence**: every mutation writes a temp file and renames it over
  the data file, so a crash cannot truncate your tasks.
- **Filtering, sorting, pagination**: `?done=&priority=&tag=&q=&sort=&order=&limit=&offset=`.
- **Conditional GET**: strong `ETag` on every GET, `304 Not Modified` when
  `If-None-Match` matches.
- **Request plumbing**: correlation ids (incoming `x-request-id` is echoed),
  JSON-lines request logs with durations, localhost-only CORS, `HEAD` support.
- **Safety rails**: 64 KiB body limit, in-memory token bucket per client,
  graceful shutdown on `SIGINT`/`SIGTERM`, generic 500s that never leak stacks.
- **OpenAPI 3.1** description in [`openapi.yaml`](openapi.yaml) and a
  copy-pasteable curl cookbook in [`examples/curl.md`](examples/curl.md).
- **Zero dependencies**: `npm install` is not part of the workflow.

## Endpoints

| Method | Path | Purpose | Success | Notes |
|--------|------|---------|---------|-------|
| `GET` | `/health` | Liveness + task count | `200` | `{status, tasks, uptimeSeconds}` |
| `GET` | `/tasks` | List tasks | `200` | filters, sort, pagination, `ETag` |
| `POST` | `/tasks` | Create a task | `201` | `Location: /tasks/{id}`, `title` required |
| `GET` | `/tasks/{id}` | Fetch one task | `200` | `ETag`, `304` on match |
| `PUT` | `/tasks/{id}` | Replace a task | `200` | omitted optional fields reset |
| `PATCH` | `/tasks/{id}` | Partial update | `200` | empty body is a `400` |
| `DELETE` | `/tasks/{id}` | Delete a task | `204` | no body |

Query parameters for `GET /tasks`:

| Parameter | Values | Default |
|-----------|--------|---------|
| `done` | `true`, `false` | all |
| `priority` | `low`, `medium`, `high` | all |
| `tag` | any tag string | all |
| `q` | substring of title or description | none |
| `sort` | `id`, `title`, `priority`, `done`, `dueDate`, `createdAt`, `updatedAt` | `createdAt` |
| `order` | `asc`, `desc` | `desc` |
| `limit` | `1..100` | `20` |
| `offset` | `>= 0` | `0` |

Error codes: `bad_request` (400), `not_found` (404), `method_not_allowed` (405),
`conflict` (409), `payload_too_large` (413), `validation_failed` (422),
`too_many_requests` (429), `internal_error` (500).

## Quickstart

No install step: there are no dependencies to fetch.

```bash
git clone https://github.com/ShonjoyAZ/taskapi.git
cd taskapi
npm test          # 55 tests, no network, no install
npm start         # http://127.0.0.1:3000
```

```
{"time":"2026-11-30T13:07:21.220Z","level":"info","message":"taskapi listening","url":"http://127.0.0.1:3000","version":"0.9.0","dataFile":"/path/to/taskapi/data/tasks.json"}
```

Create your first task:

```bash
curl -s -X POST http://127.0.0.1:3000/tasks \
  -H 'content-type: application/json' \
  -d '{"title":"Write the release notes","description":"Summarise the 0.9.0 changes","priority":"high","tags":["release","docs"],"dueDate":"2026-12-01"}'
```

```
HTTP/1.1 201 Created
x-request-id: 5c6dd666-c361-4cb5-a381-1eb5508718ab
location: /tasks/1
content-length: 244

{"id":1,"title":"Write the release notes","description":"Summarise the 0.9.0 changes","done":false,"priority":"high","tags":["release","docs"],"dueDate":"2026-12-01","createdAt":"2026-11-30T13:09:20.553Z","updatedAt":"2026-11-30T13:09:20.553Z"}
```

Fetch it back, with the headers that matter:

```bash
curl -s -i http://127.0.0.1:3000/tasks/1
```

```
HTTP/1.1 200 OK
x-request-id: 720a8e03-ba9b-4998-b529-0cbe16ec7072
x-ratelimit-remaining: 118
etag: "Fy38dA21_DnUyEE9QzpmrpkYBmU"
cache-control: no-cache
content-type: application/json; charset=utf-8
content-length: 244
```

Ids, timestamps and ETags differ between runs; the shapes do not.

## Configuration

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `3000` | Listen port (`0` picks a free port) |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `TASKAPI_DATA` | `data/tasks.json` | Data file; the directory is created on demand |
| `TASKAPI_RATE_CAPACITY` | `120` | Tokens per client bucket |
| `TASKAPI_RATE_REFILL` | `30` | Tokens restored per second |

The same knobs are available programmatically:

```js
import { createServer } from './src/server.js';

const app = createServer({
  dataFile: '/tmp/demo/tasks.json',
  maxBodyBytes: 16 * 1024,
  rateLimit: { capacity: 10, refillPerSecond: 1 },
});
const { url } = await app.listen({ port: 0 });
console.log(url);                 // http://127.0.0.1:54321
await app.close();
```

## Examples

List with filtering and sorting:

```bash
curl -s 'http://127.0.0.1:3000/tasks?priority=high&sort=dueDate&order=asc&limit=2'
```

```json
{"items":[{"id":1,"title":"Write the release notes","description":"Summarise the 0.9.0 changes","done":false,"priority":"high","tags":["release","docs"],"dueDate":"2026-12-01","createdAt":"2026-11-30T13:09:20.553Z","updatedAt":"2026-11-30T13:09:20.553Z"}],"total":1,"limit":2,"offset":0}
```

Patch one field:

```bash
curl -s -X PATCH http://127.0.0.1:3000/tasks/1 \
  -H 'content-type: application/json' \
  -d '{"done":true}'
```

```json
{"id":1,"title":"Write the release notes","description":"Summarise the 0.9.0 changes","done":true,"priority":"high","tags":["release","docs"],"dueDate":"2026-12-01","createdAt":"2026-11-30T13:09:20.553Z","updatedAt":"2026-11-30T13:09:20.575Z"}
```

Every failure looks the same:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "\"priority\" must be one of low, medium, high, got \"urgent\"",
    "status": 422,
    "details": { "field": "priority", "allowed": ["low", "medium", "high"] },
    "requestId": "b2085072-4808-4808-962a-157de5ecd6e5"
  }
}
```

A full tour of every endpoint, including 304s, 405s, CORS preflights and 429s,
lives in [`examples/curl.md`](examples/curl.md).

## Design notes

**Router.** `src/router.js` compiles `/tasks/:id` into literal and parameter
segments and matches segment counts exactly. It distinguishes "no such path"
(404) from "wrong method" (405) by collecting every route that matches the path
first, then looking for the method - which also lets it emit a correct `allow`
header and treat `HEAD` as `GET`.

**Store.** `src/store.js` keeps tasks in a `Map` and persists the whole
collection as a versioned JSON document. Writes go to a unique temp file first
and are then renamed over the target, which is atomic on POSIX file systems;
temp files are cleaned up if the write fails. Ids come from a persisted counter,
so restarting the process never reuses an id. Filtering happens before sorting,
sorting before pagination, and `total` reports the post-filter count.

**Validation.** `src/handlers.js` separates *shape* from *meaning*. Wrong types,
unknown fields and missing required fields are `BadRequest` (400); values that
parse but cannot be used (empty title, title over 200 characters, unknown
priority, malformed date, more than 10 tags) are `ValidationFailed` (422).
Titles are unique ignoring case, which is a state conflict (409).

**Middleware.** `src/middleware.js` exports factories, not global state: each
call to `rateLimit()` owns its own bucket map, so tests can spin up servers with
different limits in the same process. The token bucket refills by elapsed time
and evicts the least recently seen client when the map grows past 5000 entries.
CORS only answers origins matching `localhost`, `127.0.0.1` or `[::1]`.
`etagFor()` hashes the exact JSON bytes and `isFresh()` does a weak comparison.

**HTTP details.** Request bodies are capped (64 KiB by default) using the
declared `content-length` first and a streaming guard second; oversized bodies
are drained so the client receives a real 413 instead of a reset. GET responses
carry an ETag; `sendResult()` turns a matching `If-None-Match` into a bare 304.
Request logs are JSON lines with `requestId`, status and duration in
milliseconds. `attachGracefulShutdown()` closes the listener, waits for
in-flight responses and forces an exit after a timeout.

## Testing

```bash
npm test
```

```
# tests 55
# suites 0
# pass 55
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 389.197864
```

The suite uses only `node:test` and `node:assert`:

- `tests/store.test.js` - ids, defaults, atomic persistence, reload, filters,
  sort order across every sortable field, pagination, query validation.
- `tests/router.test.js` - literal and parameter matching, decoding, 404 vs 405,
  `allow` headers, `HEAD` fallback, registration errors.
- `tests/api.test.js` - real HTTP against a server on port 0 with a temp data
  file: CRUD, PATCH/PUT semantics, 400/404/405/409/413/422/429, ETag/304,
  HEAD, CORS, request ids, persistence across instances, `readConfig`.

Run a single file with `node --test tests/store.test.js`, or watch mode with
`node --test --watch`.

## Project structure

```
taskapi/
├── src/
│   ├── server.js        # http factory, body limit, logging, shutdown, CLI
│   ├── router.js        # pattern router with 404/405 handling
│   ├── store.js         # JSON-file store, atomic writes, filter/sort/page
│   ├── handlers.js      # CRUD + PATCH handlers and validation
│   ├── middleware.js    # request id, CORS, token bucket, ETag helpers
│   └── errors.js        # HttpError classes + error -> JSON envelope
├── tests/
│   ├── store.test.js
│   ├── router.test.js
│   └── api.test.js
├── examples/
│   └── curl.md          # every endpoint with real output
├── openapi.yaml         # OpenAPI 3.1 description
├── Dockerfile           # node:22-alpine, runs as the "node" user
├── package.json
├── CHANGELOG.md
├── LICENSE
└── README.md
```

## Docker

```bash
docker build -t taskapi .
docker run --rm -p 3000:3000 -v taskapi-data:/data taskapi
```

The image runs as the unprivileged `node` user, keeps data in the `/data`
volume and ships a `HEALTHCHECK` that polls `/health`.

## Roadmap

- [x] CRUD + PATCH with validation and consistent error envelopes
- [x] JSON-file persistence with atomic writes and a persisted id counter
- [x] Filtering, sorting, pagination
- [x] ETag/304, request ids, duration logs, CORS, rate limiting
- [x] Graceful shutdown, OpenAPI 3.1 spec, Dockerfile
- [x] Integration tests over real HTTP on an ephemeral port
- [ ] Cursor-based pagination for collections larger than one page
- [ ] Optimistic concurrency via `If-Match` and a `version` field
- [ ] Optional SQLite or Postgres adapter behind the same `TaskStore` interface
- [ ] Structured access-log sampling and metrics endpoint

## License

Released under the MIT License. See [LICENSE](LICENSE) for the full text.

Copyright (c) 2026 Shonjoy
