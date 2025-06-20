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
and a central error envelope — about 1,650 lines of source (JSDoc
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

