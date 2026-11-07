# curl cookbook

Every command below was run against a local server started with:

```bash
PORT=8098 TASKAPI_DATA=/tmp/taskapi-curl/tasks.json npm start
```

Ids, timestamps and ETags differ between runs; everything else is verbatim
output. Start from a fresh data file if you want the same sequence of ids.

```bash
export BASE=http://127.0.0.1:8098
```

## Health

```bash
curl -s $BASE/health
```

```json
{"status":"ok","tasks":0,"uptimeSeconds":7.493}
```

## Create a task

```bash
curl -s -i -X POST $BASE/tasks \
  -H 'content-type: application/json' \
  -d '{"title":"Write the release notes","description":"Summarise the 0.9.0 changes","priority":"high","tags":["release","docs"],"dueDate":"2026-12-01"}'
```

```
HTTP/1.1 201 Created
x-request-id: 5c6dd666-c361-4cb5-a381-1eb5508718ab
x-ratelimit-remaining: 118
location: /tasks/1
content-type: application/json; charset=utf-8
content-length: 244

{"id":1,"title":"Write the release notes","description":"Summarise the 0.9.0 changes","done":false,"priority":"high","tags":["release","docs"],"dueDate":"2026-12-01","createdAt":"2026-11-30T13:07:28.609Z","updatedAt":"2026-11-30T13:07:28.609Z"}
```

Only `title` is required:

```bash
curl -s -X POST $BASE/tasks \
  -H 'content-type: application/json' \
  -d '{"title":"Review the OpenAPI spec","priority":"low"}'
```

```json
{"id":2,"title":"Review the OpenAPI spec","description":"","done":false,"priority":"low","tags":[],"dueDate":null,"createdAt":"2026-11-30T13:07:28.616Z","updatedAt":"2026-11-30T13:07:28.616Z"}
```

## List, filter, sort and paginate

```bash
curl -s "$BASE/tasks?sort=priority&order=desc&limit=20&offset=0"
```

```json
{"items":[{"id":1,"title":"Write the release notes","description":"Summarise the 0.9.0 changes","done":false,"priority":"high","tags":["release","docs"],"dueDate":"2026-12-01","createdAt":"2026-11-30T13:07:28.609Z","updatedAt":"2026-11-30T13:07:28.609Z"},{"id":2,"title":"Review the OpenAPI spec","description":"","done":false,"priority":"low","tags":[],"dueDate":null,"createdAt":"2026-11-30T13:07:28.616Z","updatedAt":"2026-11-30T13:07:28.616Z"}],"total":2,"limit":20,"offset":0}
```

Other useful filters:

```bash
curl -s "$BASE/tasks?done=true"
curl -s "$BASE/tasks?priority=high"
curl -s "$BASE/tasks?tag=docs"
curl -s "$BASE/tasks?q=release"
curl -s "$BASE/tasks?sort=dueDate&order=asc&limit=5"
```

## Read one task

```bash
curl -s $BASE/tasks/1
```

```json
{"id":1,"title":"Write the release notes","description":"Summarise the 0.9.0 changes","done":false,"priority":"high","tags":["release","docs"],"dueDate":"2026-12-01","createdAt":"2026-11-30T13:07:28.609Z","updatedAt":"2026-11-30T13:07:28.609Z"}
```

## Conditional GET (ETag / 304)

Capture the ETag, then send it back:

```bash
ETAG=$(curl -s -D - -o /dev/null $BASE/tasks/1 | grep -i '^etag:' | tr -d '\r' | cut -d' ' -f2)
echo "$ETAG"
# "t3vKa6NiVEXtNk_Rc44-dqeK_e0"

curl -s -i $BASE/tasks/1 -H "if-none-match: $ETAG" | head -3
```

```
HTTP/1.1 304 Not Modified
x-request-id: da40d841-edc5-4e15-983c-4147c78d162e
x-ratelimit-remaining: 114
```

## Partial update (PATCH)

```bash
curl -s -X PATCH $BASE/tasks/1 \
  -H 'content-type: application/json' \
  -d '{"done":true}'
```

```json
{"id":1,"title":"Write the release notes","description":"Summarise the 0.9.0 changes","done":true,"priority":"high","tags":["release","docs"],"dueDate":"2026-12-01","createdAt":"2026-11-30T13:07:28.609Z","updatedAt":"2026-11-30T13:07:28.644Z"}
```

## Full replacement (PUT)

Omitted optional fields fall back to their defaults:

```bash
curl -s -X PUT $BASE/tasks/2 \
  -H 'content-type: application/json' \
  -d '{"title":"Review the OpenAPI spec","priority":"medium","tags":["docs"]}'
```

```json
{"id":2,"title":"Review the OpenAPI spec","description":"","done":false,"priority":"medium","tags":["docs"],"dueDate":null,"createdAt":"2026-11-30T13:07:28.616Z","updatedAt":"2026-11-30T13:07:28.650Z"}
```

## Delete

```bash
curl -s -i -X DELETE $BASE/tasks/2 | head -2
```

```
HTTP/1.1 204 No Content
x-request-id: d91261a3-b51d-4601-a444-9685f0acfcd9
```

