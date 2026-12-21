# Crypto Server Data Manager

A responsive operations dashboard plus a Node.js / Express API for ingesting public Binance spot-market data into PostgreSQL. The UI uses vanilla JavaScript modules and Vite. The backend includes a resilient Binance REST/WebSocket connector, batched PostgreSQL writes, HTTP and WebSocket endpoints, and browser-safe same-origin API proxying.

> **Demo note:** The dashboard retains fallback/demo telemetry for infrastructure views that are not backed by an actual server agent. Binance market prices, top-of-book quotes, stored market history, PostgreSQL database size/activity, sync-job records, and bandwidth logs are backed by the API when configured. No Binance trading endpoints or private Binance keys are used.

## Requirements

- Node.js 20 or later
- PostgreSQL 14 or later
- Optional Redis 6.2 or later for shared hot-price caching (the API gracefully falls back to PostgreSQL if Redis is not configured or temporarily unavailable)
- Network access from the API server to your PostgreSQL instance and Binance public market-data API/stream hosts

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env` and set `DATABASE_URL` to the existing PostgreSQL connection string. The service applies `server/db/schema.sql` at startup using idempotent `CREATE ... IF NOT EXISTS` statements. It needs permission to create tables and indexes in the configured database. Do not commit `.env` or put credentials in source code.

For shared low-latency reads, set `REDIS_URL` (for example `redis://127.0.0.1:6379`). Binance WebSocket ticker and best-bid/ask events update Redis hashes with a configurable `MARKET_CACHE_TTL_SECONDS` (default 60). `/api/coins` and `/api/market/:symbol` read these hot values first; a cache miss or Redis outage falls back to PostgreSQL. PostgreSQL remains the durable source of truth. Redis is optional for development, but recommended for production reads.

For a managed PostgreSQL service, set `PGSSL=require`. Keep `PGSSL_REJECT_UNAUTHORIZED=true` unless you are intentionally using a local/test certificate.

Start the backend and UI together:

```bash
npm run dev
```

Vite serves the UI on port 5173 and proxies `/api` and `/api/ws` to the API on port 3001. Or use separate terminals with `npm run dev:api` and `npm run dev:ui`. The backend waits and retries briefly for PostgreSQL during startup; if the database remains unavailable, it exits with a non-secret diagnostic.

Production commands:

```bash
npm run build
npm run start:api
npm run preview
```

Set a long, random `API_TOKEN` before exposing the API publicly. To connect the dashboard, open **Settings → API access** and enter that token. It is held in the current browser tab's session storage (not a URL or persistent local storage) and sent only in the `Authorization` header. Use **Clear** to remove it from the tab.

For cross-origin deployments, set `ALLOWED_ORIGINS` to a comma-separated exact list of trusted UI origins. Keep TLS enabled for PostgreSQL and HTTPS/WSS enabled at the public reverse proxy. The app does not serve credentials or Binance API keys to the UI.

## Binance ingestion

`BINANCE_SYMBOLS` is a comma-separated allowlist (defaults to BTCUSDT, ETHUSDT, SOLUSDT, ADAUSDT, DOGEUSDT, LTCUSDT). Startup fetches Binance spot exchange metadata, connects to combined `@ticker` and `@bookTicker` streams, and retries disconnected streams with exponential backoff. Real-time prices and top-of-book changes come from these WebSocket streams—not REST ticker polling—and are broadcast to UI clients, persisted in batches, and written to the Redis hot cache. REST is limited to exchange metadata and initial/periodic historical-kline backfill. REST calls are paced and retry Binance 429/418 rate limits using `Retry-After` when supplied.

The order-book API exposes Binance **best bid/ask and quantities** from `@bookTicker`; it is not a full depth snapshot/order-book implementation.

## API endpoints

All responses are JSON. Unless `API_TOKEN` is empty in local development, send `Authorization: Bearer <API_TOKEN>` on HTTP requests. When the token is enabled, WebSocket clients send `{ "type": "auth", "token": "..." }` immediately after connecting to `/api/ws`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | PostgreSQL, Binance WebSocket, and optional Redis cache health |
| `GET` | `/api/coins` | Coin metadata, latest price/24h metrics, and best bid/ask |
| `GET` | `/api/market/:symbol` | Latest ticker and top-of-book for one symbol |
| `GET` | `/api/market/:symbol/history?interval=1m&limit=200` | Stored historical kline points (`limit` up to 1000; optional `from` / `to` ISO dates) |
| `GET` | `/api/streams` | Active symbols, current snapshots, Binance stream state, connected UI sockets |
| `GET` | `/api/storage/metrics` | PostgreSQL database bytes, optional quota utilization, connection load, largest tables, queue health |
| `GET` | `/api/sync/jobs?status=active` | Sync-job inventory and status counts |
| `POST` | `/api/sync/jobs` | Queue a sync job: `{ "symbol":"BTCUSDT", "jobType":"Snapshot sync", "target":"primary", "bytesTotal": 1234 }` |
| `PATCH` | `/api/sync/jobs/:id` | Update job status/progress/bytes; statuses: active, queued, paused, completed, failed, cancelled |
| `GET` | `/api/metrics/throughput?window=24h&bucket=5m` | Ingest/egress bandwidth history in bits/s and event totals |
| `GET` | `/api/metrics/summary` | Active coin, market-update, and sync-job counts |
| `WS` | `/api/ws` | Live `ticker` and `order_book` events plus an initial snapshot |

The API applies Helmet security headers, a JSON body-size limit, per-IP rate limiting, input validation, sanitized internal errors, and optional bearer-token protection. Public Binance endpoints do not require a Binance API key. Never use a Binance secret key in this market-data-only service.

## FastAPI / TimescaleDB backend (Python)

A separate production-oriented FastAPI service is available under `fastapi_backend/`; it does not replace the existing Express service unless you choose to deploy it as the telemetry API. It targets Python 3.11+, PostgreSQL 14+, and TimescaleDB 2.14+.

```bash
cd fastapi_backend
python -m venv .venv
. .venv/bin/activate
pip install -e '.[test]'
cp .env.example .env
# Edit TIMESCALEDB_URL and set TELEMETRY_API_TOKEN for production.
python -m app.migrate
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1
```

The API uses an asyncpg pool (`DB_POOL_MIN_SIZE` / `DB_POOL_MAX_SIZE`), bounded asynchronous ingestion queue and batched binary `COPY` into hypertables. Schema changes are separate from service startup by default; `AUTO_MIGRATE=true` is available only when the service is deliberately granted DDL permissions. The Dockerfile is at `fastapi_backend/Dockerfile`; run one worker per container because its in-process telemetry WebSocket hub is intentionally single-process.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health/live`, `/health/ready` | Liveness and TimescaleDB readiness checks |
| `GET` | `/api/v1/telemetry/overview` | Combined drive capacity, ingest/egress, node sync, and alert summary |
| `GET` | `/api/v1/storage/drives`, `/api/v1/storage/history?hours=168` | Latest multi-drive capacity and hourly continuous aggregate |
| `GET` | `/api/v1/streams/current`, `/api/v1/streams/history?hours=24` | Current aggregate/per-coin throughput and minute-level continuous aggregates |
| `GET` | `/api/v1/nodes/sync`, `/api/v1/nodes/sync/history?hours=24` | Latest sync state and five-minute historical rollups |
| `GET` | `/api/v1/system/current`, `/api/v1/system/history?hours=24` | Per-host CPU, memory, and load metrics |
| `GET` | `/api/v1/sync/queue/current`, `/api/v1/sync/queue/history?hours=24` | Queue depth, active/failed work, and wait-time history |
| `GET`, `PATCH` | `/api/v1/alerts`, `/api/v1/alerts/{alert_id}` | Critical/open alerts and acknowledge/resolve actions |
| `POST` | `/api/v1/ingest/batch` | Queue a bounded batch of storage, per-coin streams, node sync, host resource, queue, and alert samples |
| `GET` | `/api/v1/ingest/status` | Batch queue and writer health |
| `GET` | `/api/v1/dashboard/overview`, `/api/v1/analytics/summary`, `/api/v1/nodes`, `/api/v1/topology` | Aggregated overview, analytics, node state, and graph inventory |
| `GET`, `PUT` | `/api/v1/clusters`, `/api/v1/clusters/{cluster_id}` | Storage-cluster inventory and drive associations |
| `PUT` | `/api/v1/topology/links/{link_id}` | Maintain network topology edges |
| `GET`, `PUT`, `DELETE` | `/api/v1/runbooks`, `/api/v1/runbooks/{runbook_id}` | Typed operational runbook definitions |
| `GET`, `POST` | `/api/v1/backups` | Backup history and asynchronous backup commands |
| `POST`, `GET` | `/api/v1/commands` | Durable, idempotent command queue and status |
| `POST` | `/api/v1/agents/commands/poll`, `/api/v1/agents/commands/{id}/result` | Separately authenticated agents lease and report commands |
| `POST` | `/api/v1/query/execute` | Bounded, read-only query templates over approved datasets |
| `WS` | `/api/v1/ws/telemetry` | Ready snapshot and live committed telemetry/alert/control events |

Protected dashboard REST calls use `Authorization: Bearer <TELEMETRY_API_TOKEN>`. Command agents use separate per-host `CONTROL_AGENT_TOKENS` secrets sent in `X-Control-Agent-Token`, so the dashboard bearer cannot claim or report agent work. If a token is configured, WebSocket clients send `{ "type": "auth", "token": "..." }` as their first JSON message. WebSocket origins are checked against `TELEMETRY_ALLOWED_ORIGINS` (or same-host origins when no list is configured). Production startup rejects missing/short API tokens. The schema defines five Timescale hypertables, indexes, compression/retention policies, and minute/hour/five-minute Continuous Aggregates for storage, streams, host resources, node sync, and queue health.

The Settings screen includes the FastAPI base URL, bearer-key rotation, TimescaleDB connection URL, and pool-size controls. The database URL and rotated API key are write-only from the UI: the backend validates a replacement TimescaleDB pool before switching traffic, then saves credentials using Fernet encryption to `RUNTIME_CONFIG_FILE` with owner-only file permissions. Set `CONFIG_ENCRYPTION_KEY` from your secret manager (generate one with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`) and mount the runtime-config directory on persistent storage. Back up the encryption key separately. Without that key, saved credential updates are disabled and the Settings page reports that configuration remains environment-managed. The UI keeps its API bearer token in tab-scoped session storage; database credentials are never persisted in browser storage. When using Vite, `/api/v1` proxies to FastAPI on port 8000 and `/api` continues to proxy to Express on port 3001.

Dashboard control operations are persisted to `dashboard_commands` and return immediately; agents claim them separately with row leases and `FOR UPDATE SKIP LOCKED`. The telemetry ingestion worker and agent sampler remain independent of command execution. Commands use a typed allowlist, idempotency keys, bounded payloads, and agent-reported results; no arbitrary shell execution is exposed. The query console API accepts approved datasets, time windows, and row limits rather than arbitrary SQL.

Run the Python tests from the service directory with `pytest`. The companion host-side collector and opt-in command adapter client are in `backend/telemetry_agent.py`; install from `backend/requirements.txt` and configure source endpoints in `backend/.env.example`. It polls node/queue/coin JSON endpoints concurrently, submits bounded telemetry batches, and uses a separate constrained worker pool to forward typed commands. See `backend/README.md` for payload formats.

## PostgreSQL schema

`server/db/schema.sql` defines:

- `coins`: symbol metadata and exchange status.
- `market_ticks`: append-only real-time market observations, range-partitioned with a default partition, plus symbol/time and BRIN indexes.
- `current_market`: one efficiently queryable latest 24-hour ticker row per coin.
- `order_book_tops`: latest best bid/ask and quantities per coin.
- `historical_klines`: normalized OHLCV intervals with a coin/interval/time primary key and descending history index.
- `bandwidth_logs`: periodic Binance ingest and API egress bytes/event counts.
- `sync_jobs`: persistent queue state and progress with status/time indexes.
- `storage_clusters`: optional configured cluster capacity metadata.

Real-time observations are buffered and inserted in batches; latest-market and order-book rows are upserted. Redis holds expiring latest ticker/book fields for fast reads while PostgreSQL remains durable history. If Redis is unavailable, the API reads from PostgreSQL; if PostgreSQL drops temporarily, the in-memory market queue is retried up to its configured bound (`maxWsQueue`); oldest pending events are dropped only on overflow and the drop count is reported in storage/stream health. For durable buffering across process restarts, add a message broker or local write-ahead queue.

## Project structure

```text
.
├── index.html
├── vite.config.js
├── server/
│   ├── index.js              # HTTP/WebSocket server and lifecycle
│   ├── app.js                # Express middleware, auth, rate limits, errors
│   ├── config.js             # Environment-backed service config
│   ├── db/
│   │   ├── pool.js           # PostgreSQL pool and health check
│   │   ├── migrate.js        # Schema initialization and coin upserts
│   │   └── schema.sql        # Tables, constraints, and query indexes
│   ├── routes/api.js         # REST endpoints
│   └── services/
│       ├── binance.js        # REST sync, market WebSocket, backoff
│       ├── market-store.js   # Normalize, broadcast, batch persistence
│       ├── price-cache.js    # Optional Redis hot-price cache and health
│       └── bandwidth.js      # Periodic ingress/egress accounting
└── src/
    ├── main.js
    ├── styles.css
    ├── components/           # SVG charts and toasts
    ├── data/                 # UI fallback/demo data
    ├── features/             # Dashboard sections and navigation
    └── lib/                  # DOM, local storage, and API client
```

Run checks with `npm test` and build the UI with `npm run build`.
