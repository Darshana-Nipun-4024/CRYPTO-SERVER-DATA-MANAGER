CREATE TABLE IF NOT EXISTS coins (
  id BIGSERIAL PRIMARY KEY,
  symbol TEXT NOT NULL UNIQUE,
  base_asset TEXT NOT NULL,
  quote_asset TEXT NOT NULL,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','delisted')),
  binance_status TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS market_ticks (
  id BIGSERIAL,
  coin_id BIGINT NOT NULL REFERENCES coins(id) ON DELETE CASCADE,
  price NUMERIC(30,12) NOT NULL,
  price_change_pct NUMERIC(14,8),
  quote_volume NUMERIC(30,8),
  trade_count BIGINT,
  event_time TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, event_time)
) PARTITION BY RANGE (event_time);

CREATE TABLE IF NOT EXISTS market_ticks_default PARTITION OF market_ticks DEFAULT;
CREATE INDEX IF NOT EXISTS market_ticks_coin_time_idx ON market_ticks (coin_id, event_time DESC);
CREATE INDEX IF NOT EXISTS market_ticks_time_brin_idx ON market_ticks USING BRIN (event_time);

CREATE TABLE IF NOT EXISTS current_market (
  coin_id BIGINT PRIMARY KEY REFERENCES coins(id) ON DELETE CASCADE,
  last_price NUMERIC(30,12),
  price_change_pct NUMERIC(14,8),
  quote_volume NUMERIC(30,8),
  trade_count BIGINT,
  event_time TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_book_tops (
  coin_id BIGINT PRIMARY KEY REFERENCES coins(id) ON DELETE CASCADE,
  bid_price NUMERIC(30,12) NOT NULL,
  bid_quantity NUMERIC(30,12) NOT NULL,
  ask_price NUMERIC(30,12) NOT NULL,
  ask_quantity NUMERIC(30,12) NOT NULL,
  event_time TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS historical_klines (
  coin_id BIGINT NOT NULL REFERENCES coins(id) ON DELETE CASCADE,
  interval TEXT NOT NULL,
  open_time TIMESTAMPTZ NOT NULL,
  close_time TIMESTAMPTZ NOT NULL,
  open NUMERIC(30,12) NOT NULL,
  high NUMERIC(30,12) NOT NULL,
  low NUMERIC(30,12) NOT NULL,
  close NUMERIC(30,12) NOT NULL,
  volume NUMERIC(30,12) NOT NULL,
  quote_volume NUMERIC(30,12) NOT NULL,
  trade_count BIGINT NOT NULL,
  taker_buy_base_volume NUMERIC(30,12),
  taker_buy_quote_volume NUMERIC(30,12),
  PRIMARY KEY (coin_id, interval, open_time)
);
CREATE INDEX IF NOT EXISTS historical_klines_coin_interval_time_idx ON historical_klines (coin_id, interval, open_time DESC);

CREATE TABLE IF NOT EXISTS bandwidth_logs (
  id BIGSERIAL PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('ingest','egress')),
  bytes BIGINT NOT NULL DEFAULT 0,
  event_count BIGINT NOT NULL DEFAULT 0,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bandwidth_logs_time_direction_idx ON bandwidth_logs (recorded_at DESC, direction);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id BIGSERIAL PRIMARY KEY,
  symbol TEXT NOT NULL REFERENCES coins(symbol),
  job_type TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT 'primary',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('active','queued','paused','completed','failed','cancelled')),
  progress NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  bytes_total BIGINT NOT NULL DEFAULT 0,
  bytes_processed BIGINT NOT NULL DEFAULT 0,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sync_jobs_status_updated_idx ON sync_jobs (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS sync_jobs_symbol_created_idx ON sync_jobs (symbol, created_at DESC);

CREATE TABLE IF NOT EXISTS storage_clusters (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  cluster_type TEXT NOT NULL,
  capacity_bytes BIGINT NOT NULL CHECK (capacity_bytes > 0),
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
