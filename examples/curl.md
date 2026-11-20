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

## Error responses

Missing required field:

```bash
curl -s -X POST $BASE/tasks -H 'content-type: application/json' -d '{}'
```

```json
{"error":{"code":"bad_request","message":"\"title\" is required","status":400,"details":{"field":"title"},"requestId":"8322ec6b-419b-4a5f-b808-b995094281d6"}}
```

Unusable value (422, not 400):

```bash
curl -s -X POST $BASE/tasks \
  -H 'content-type: application/json' \
  -d '{"title":"Urgent thing","priority":"urgent"}'
```

```json
{"error":{"code":"validation_failed","message":"\"priority\" must be one of low, medium, high, got \"urgent\"","status":422,"details":{"field":"priority","allowed":["low","medium","high"]},"requestId":"b2085072-4808-4808-962a-157de5ecd6e5"}}
```

Duplicate title:

```bash
curl -s -X POST $BASE/tasks \
  -H 'content-type: application/json' \
  -d '{"title":"write the RELEASE notes"}'
```

```json
{"error":{"code":"conflict","message":"Another task already uses the title \"Write the release notes\"","status":409,"details":{"field":"title","conflictingTaskId":1},"requestId":"a88d5945-cc41-4992-9320-3bd4dde66f59"}}
```

Unknown id:

```bash
curl -s $BASE/tasks/999
```

```json
{"error":{"code":"not_found","message":"Task 999 not found","status":404,"requestId":"1e7e2b62-0284-47f5-b6b9-b5339eaafb40"}}
```

Wrong method (note the `allow` header):

```bash
curl -s -i -X DELETE $BASE/tasks | head -5
```

```
HTTP/1.1 405 Method Not Allowed
x-request-id: 770739d2-f49c-4713-b6ad-c84bca1e2c6e
x-ratelimit-remaining: 106
content-type: application/json; charset=utf-8
allow: GET, POST, HEAD
```

Non-numeric id:

```bash
curl -s $BASE/tasks/abc
```

```json
{"error":{"code":"bad_request","message":"Task id must be a positive integer, got \"abc\"","status":400,"details":{"parameter":"id","received":"abc"},"requestId":"742bb81a-ff22-4f0c-8350-cb0c3f592393"}}
```

Malformed JSON:

```bash
curl -s -X POST $BASE/tasks -H 'content-type: application/json' -d '{"title": '
```

```json
{"error":{"code":"bad_request","message":"Request body is not valid JSON","status":400,"requestId":"cf3be201-de0b-4914-9c2d-efb37ccb69da"}}
```

## CORS preflight

```bash
curl -s -i -X OPTIONS $BASE/tasks \
  -H 'Origin: http://localhost:5173' \
  -H 'Access-Control-Request-Method: POST' | head -8
```

```
HTTP/1.1 204 No Content
x-request-id: bf03937b-1ffa-411c-aeeb-a1c3b8efdf90
vary: origin
access-control-allow-origin: http://localhost:5173
access-control-allow-methods: GET, POST, PUT, PATCH, DELETE, OPTIONS
access-control-allow-headers: content-type, if-none-match, x-request-id
access-control-expose-headers: etag, location, x-request-id, x-ratelimit-remaining
access-control-max-age: 600
```

## Rate limiting

The default bucket allows 120 requests with a refill of 30 per second. To make
the behaviour visible in one command, start the server with a tiny bucket:

```bash
PORT=8096 TASKAPI_DATA=/tmp/taskapi-curl/tasks.json \
  TASKAPI_RATE_CAPACITY=5 TASKAPI_RATE_REFILL=0.001 npm start
```

Then send eight requests:

```bash
for i in $(seq 1 8); do
  curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8096/health
done | sort | uniq -c
```

```
      5 200
      3 429
```

The rejected responses carry `retry-after` and a `retryAfter` detail:

```bash
curl -s -i http://127.0.0.1:8096/health | head -6
```

```
HTTP/1.1 429 Too Many Requests
x-request-id: 86547ab2-d815-4354-8659-64c99497bb7b
content-type: application/json; charset=utf-8
retry-after: 1000
content-length: 210
Date: Mon, 30 Nov 2026 13:08:27 GMT
```

```json
{"error":{"code":"too_many_requests","message":"Too many requests, slow down","status":429,"details":{"retryAfter":1000,"capacity":5,"refillPerSecond":0.001},"requestId":"32f4f072-9510-40f3-9485-98e8b9248acd"}}
```

## Oversized body

The default limit is 64 KiB (65536 bytes). A larger body is refused before it
is parsed:

```bash
python3 -c "import json;print(json.dumps({'title':'x'*70000}))" > /tmp/big.json
curl -s -X POST $BASE/tasks -H 'content-type: application/json' --data-binary @/tmp/big.json
```

```json
{"error":{"code":"payload_too_large","message":"Request body must be at most 65536 bytes","status":413,"requestId":"9676e08d-45db-4b02-9490-622b66974d95"}}
```

## HEAD request

`HEAD` reuses the `GET` handler and returns the headers only:

```bash
curl -s -I $BASE/tasks | head -5
```

```
HTTP/1.1 200 OK
x-request-id: 76373e52-2834-488c-bb47-cebc7d75544a
x-ratelimit-remaining: 117
etag: "cqY_nn7ue3XMIsEhOOkw-89Ticg"
cache-control: no-cache
```
