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

