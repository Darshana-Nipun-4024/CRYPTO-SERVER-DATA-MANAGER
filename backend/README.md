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
| `NODE_CONTROL_URL` | unset | Typed command adapter endpoint; unset disables command polling |
| `CONTROL_AGENT_TOKEN` | empty | Agent-only key for secure command poll/result endpoints; required with control URL |
| `NODE_CONTROL_TOKEN` | empty | Optional bearer key for the control adapter |
| `COMMAND_POLL_INTERVAL_SECONDS` | `3` | Independent control-plane poll interval |
| `COMMAND_CONCURRENCY` | `2` | Maximum concurrent control executions (1–8) |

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

## Control command processing

Control commands are opt-in: set `NODE_CONTROL_URL` to the node manager's typed command endpoint. The agent uses an independent HTTP client, poller, bounded command queue, and small worker pool, so long-running control actions do not block metric sampling or batch reporting. Register a unique high-entropy `CONTROL_AGENT_TOKENS` secret for each host ID in the API environment and put that host's value in the agent's `CONTROL_AGENT_TOKEN`; agent-only poll/result routes do not use the dashboard bearer key. Commands are never executed through a shell. The adapter receives `command_id`, `command_type`, `target_id`, validated `args`, and an idempotency header; it should make repeated deliveries safe and return JSON. The agent reports success or failure to the control API. The server stores commands durably with leases, FIFO claiming (`SKIP LOCKED`), retries, idempotency keys, and audit results. A lost agent lease allows another poll to retry the command.

Supported command kinds are `sync.pause`, `sync.resume`, `sync.retry`, `node.drain`, `cluster.scrub`, `cluster.rebalance`, `backup.start`, and `runbook.execute`. Every command is pinned to a required `target_agent` (the same value as `CSDM_HOST_ID`) and has a required idempotency key. Example authenticated API body:

```json
{"command_type":"sync.pause","target_agent":"csdm-node-01","target_id":"btc-node-01","args":{"reason":"operator request"},"idempotency_key":"pause-btc-2026-12-16-01"}
```

Dashboard requests enqueue commands; they do not synchronously invoke node operations. Only deployments with an explicitly configured control adapter process them. The adapter should quickly enqueue/accept the typed operation and return JSON; use the `command_id` idempotency key to prevent duplicate execution after lease recovery.

## Performance and delivery

- Samples all optional HTTP sources concurrently using a single reusable async HTTP connection pool.
- Reads local OS metrics with `asyncio.to_thread`; CPU sampling is non-blocking, and disk counters are differenced between samples.
- Sends a single batch per cycle, with a hard record cap matching the FastAPI validation limit.
- Uses bounded HTTP connection counts, request timeouts, and an in-memory bounded retry outbox with exponential backoff. If the outbox fills during a long outage, it drops the oldest batch rather than allowing unbounded memory growth.
- The API stages and batch-inserts samples into TimescaleDB hypertables, with per-coin, system-health and sync-queue Continuous Aggregates.

The FastAPI service expects the expanded schema from `fastapi_backend/sql/schema.sql`; apply the migration before sending the new `system`, `sync_queue`, or per-coin `streams` fields.
