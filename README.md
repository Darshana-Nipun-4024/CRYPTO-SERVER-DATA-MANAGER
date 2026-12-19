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
