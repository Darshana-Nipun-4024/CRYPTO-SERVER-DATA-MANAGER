# CSDM asynchronous telemetry agent

This agent samples the local host and optionally polls node-manager endpoints, then posts one bounded JSON batch to the FastAPI `/api/v1/ingest/batch` API. It is designed to run beside each crypto server.

## Install and run

```bash
cd backend
python -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Set TELEMETRY_API_URL and TELEMETRY_API_TOKEN for your deployment.
python telemetry_agent.py
```

The agent requires Python 3.11+. It uses `psutil` for CPU, memory, disk-partition and per-device I/O metrics and HTTPX's async client for pooled non-blocking HTTP. `SIGINT` and `SIGTERM` trigger a best-effort bounded outbox drain.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `TELEMETRY_API_URL` | `http://127.0.0.1:8000/api/v1/ingest/batch` | FastAPI batch-ingest URL |
| `TELEMETRY_API_TOKEN` | empty | Bearer token for the CSDM telemetry API |
| `CSDM_HOST_ID` | OS hostname | Stable dashboard host identity |
| `AGENT_INTERVAL_SECONDS` | `10` | Sampling/report interval (1–3600 seconds) |
| `AGENT_REQUEST_TIMEOUT_SECONDS` | `4` | HTTP timeout per poll/post |
| `MAX_INGEST_REQUEST_ITEMS` | `5000` | Maximum total samples in one API batch |
| `AGENT_MAX_SOURCE_ITEMS` | `2000` | Per-source endpoint cap |
| `AGENT_OUTBOX_CAPACITY` | `4` | Bounded in-memory retry queue |
| `SOURCE_API_TOKEN` | empty | Optional bearer key for node-manager sources |
| `NODE_STATUS_URL` | unset | Optional JSON node-status endpoint |
| `SYNC_QUEUE_URL` | unset | Optional JSON sync-queue endpoint |
| `COIN_STREAMS_URL` | unset | Optional per-coin stream-speed endpoint |

The source URLs are optional: local system and mounted-partition telemetry is still sent when those services are unset or unavailable. Configure TLS and network access controls for remote sources. Credentials are sent in authorization headers and are not included in logs or URL query strings.

## Node manager source JSON formats

Node status (`NODE_STATUS_URL`):

```json
{"nodes":[{"node_id":"btc-node-01","chain":"BTC","status":"syncing","current_height":840000,"target_height":840120,"peer_count":18,"sync_lag_seconds":2.5}]}
```

Queue health (`SYNC_QUEUE_URL`):

```json
{"queues":[{"queue_name":"sync","queued_count":12,"active_count":3,"failed_count":1,"oldest_wait_seconds":4.2}]}
```

Active coin stream rates (`COIN_STREAMS_URL`):

```json
{"streams":[{"coin":"BTC","direction":"ingest","bytes_per_second":1250000,"bytes_count":12500000},{"coin":"ETH","direction":"egress","bytes_per_second":420000,"bytes_count":4200000}]}
```

Allowed node states are `syncing`, `synced`, `stalled`, `offline`, and `error`; stream directions are `ingest` and `egress`. Invalid individual source rows are skipped while valid rows continue to be reported.

## Performance and delivery

- Samples all optional HTTP sources concurrently using a single reusable async HTTP connection pool.
- Reads local OS metrics with `asyncio.to_thread`; CPU sampling is non-blocking, and disk counters are differenced between samples.
- Sends a single batch per cycle, with a hard record cap matching the FastAPI validation limit.
- Uses bounded HTTP connection counts, request timeouts, and an in-memory bounded retry outbox with exponential backoff. If the outbox fills during a long outage, it drops the oldest batch rather than allowing unbounded memory growth.
- The API stages and batch-inserts samples into TimescaleDB hypertables, with per-coin, system-health and sync-queue Continuous Aggregates.

The FastAPI service expects the expanded schema from `fastapi_backend/sql/schema.sql`; apply the migration before sending the new `system`, `sync_queue`, or per-coin `streams` fields.
