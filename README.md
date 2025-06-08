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

