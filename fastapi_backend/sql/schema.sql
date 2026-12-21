-- Requires TimescaleDB 2.14+ and PostgreSQL 14+.
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE TABLE IF NOT EXISTS storage_drives (
    drive_id uuid PRIMARY KEY,
    name text NOT NULL,
    mount_path text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS storage_drives_name_idx ON storage_drives (name, drive_id);

CREATE TABLE IF NOT EXISTS storage_telemetry (
    drive_id uuid NOT NULL,
    recorded_at timestamptz NOT NULL,
    capacity_bytes bigint NOT NULL CHECK (capacity_bytes > 0),
    used_bytes bigint NOT NULL CHECK (used_bytes >= 0 AND used_bytes <= capacity_bytes),
    read_bytes_per_second double precision NOT NULL DEFAULT 0 CHECK (read_bytes_per_second >= 0),
    write_bytes_per_second double precision NOT NULL DEFAULT 0 CHECK (write_bytes_per_second >= 0),
    PRIMARY KEY (drive_id, recorded_at)
);
SELECT create_hypertable('storage_telemetry', 'recorded_at', if_not_exists => TRUE, chunk_time_interval => INTERVAL '1 day');
CREATE INDEX IF NOT EXISTS storage_telemetry_time_idx ON storage_telemetry (recorded_at DESC, drive_id);
CREATE INDEX IF NOT EXISTS storage_telemetry_drive_time_idx ON storage_telemetry (drive_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS stream_telemetry (
    recorded_at timestamptz NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    direction text NOT NULL CHECK (direction IN ('ingest','egress')),
    coin text NOT NULL DEFAULT 'UNKNOWN',
    bytes_per_second double precision NOT NULL CHECK (bytes_per_second >= 0),
    bytes_count bigint NOT NULL DEFAULT 0 CHECK (bytes_count >= 0),
    PRIMARY KEY (recorded_at, id)
);
ALTER TABLE stream_telemetry ADD COLUMN IF NOT EXISTS coin text NOT NULL DEFAULT 'UNKNOWN';
SELECT create_hypertable('stream_telemetry', 'recorded_at', if_not_exists => TRUE, chunk_time_interval => INTERVAL '1 day');
CREATE INDEX IF NOT EXISTS stream_telemetry_direction_time_idx ON stream_telemetry (direction, recorded_at DESC);
CREATE INDEX IF NOT EXISTS stream_telemetry_coin_time_idx ON stream_telemetry (coin, direction, recorded_at DESC);
CREATE INDEX IF NOT EXISTS stream_telemetry_time_brin_idx ON stream_telemetry USING brin (recorded_at) WITH (pages_per_range = 64);

CREATE TABLE IF NOT EXISTS node_sync_telemetry (
    observed_at timestamptz NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    node_id text NOT NULL,
    chain text NOT NULL,
    status text NOT NULL CHECK (status IN ('syncing','synced','stalled','offline','error')),
    current_height bigint NOT NULL DEFAULT 0 CHECK (current_height >= 0),
    target_height bigint NOT NULL DEFAULT 0 CHECK (target_height >= 0),
    peer_count integer NOT NULL DEFAULT 0 CHECK (peer_count >= 0),
    sync_lag_seconds double precision NOT NULL DEFAULT 0 CHECK (sync_lag_seconds >= 0),
    PRIMARY KEY (observed_at, id)
);
SELECT create_hypertable('node_sync_telemetry', 'observed_at', if_not_exists => TRUE, chunk_time_interval => INTERVAL '1 day');
CREATE INDEX IF NOT EXISTS node_sync_node_chain_time_idx ON node_sync_telemetry (node_id, chain, observed_at DESC);
CREATE INDEX IF NOT EXISTS node_sync_status_time_idx ON node_sync_telemetry (status, observed_at DESC);

CREATE TABLE IF NOT EXISTS system_telemetry (
    recorded_at timestamptz NOT NULL,
    host_id text NOT NULL,
    cpu_percent double precision NOT NULL CHECK (cpu_percent BETWEEN 0 AND 100),
    memory_total_bytes bigint NOT NULL CHECK (memory_total_bytes > 0),
    memory_used_bytes bigint NOT NULL CHECK (memory_used_bytes >= 0 AND memory_used_bytes <= memory_total_bytes),
    load_1m double precision NOT NULL DEFAULT 0 CHECK (load_1m >= 0),
    PRIMARY KEY (recorded_at, host_id)
);
SELECT create_hypertable('system_telemetry', 'recorded_at', if_not_exists => TRUE, chunk_time_interval => INTERVAL '1 day');
CREATE INDEX IF NOT EXISTS system_host_time_idx ON system_telemetry (host_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS sync_queue_telemetry (
    recorded_at timestamptz NOT NULL,
    queue_name text NOT NULL,
    queued_count integer NOT NULL CHECK (queued_count >= 0),
    active_count integer NOT NULL CHECK (active_count >= 0),
    failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
    oldest_wait_seconds double precision NOT NULL DEFAULT 0 CHECK (oldest_wait_seconds >= 0),
    PRIMARY KEY (recorded_at, queue_name)
);
SELECT create_hypertable('sync_queue_telemetry', 'recorded_at', if_not_exists => TRUE, chunk_time_interval => INTERVAL '1 day');
CREATE INDEX IF NOT EXISTS sync_queue_time_idx ON sync_queue_telemetry (queue_name, recorded_at DESC);

CREATE TABLE IF NOT EXISTS telemetry_alerts (
    alert_id uuid PRIMARY KEY,
    severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
    source text NOT NULL,
    title text NOT NULL,
    details text NOT NULL DEFAULT '',
    occurred_at timestamptz NOT NULL DEFAULT now(),
    acknowledged_at timestamptz,
    resolved_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS telemetry_alerts_open_idx ON telemetry_alerts (severity, occurred_at DESC) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS telemetry_alerts_occurred_idx ON telemetry_alerts (occurred_at DESC);

-- Minute-level stream rollups keep historical throughput queries bounded.
CREATE MATERIALIZED VIEW IF NOT EXISTS stream_throughput_1m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 minute', recorded_at) AS bucket,
       direction,
       avg(bytes_per_second)::double precision AS avg_bytes_per_second,
       max(bytes_per_second)::double precision AS peak_bytes_per_second,
       sum(bytes_count)::bigint AS bytes_total,
       count(*)::bigint AS sample_count
FROM stream_telemetry
GROUP BY bucket, direction
WITH NO DATA;
CREATE INDEX IF NOT EXISTS stream_throughput_1m_bucket_idx ON stream_throughput_1m (bucket DESC, direction);
SELECT add_continuous_aggregate_policy('stream_throughput_1m',
    start_offset => INTERVAL '14 days', end_offset => INTERVAL '1 minute',
    schedule_interval => INTERVAL '1 minute', if_not_exists => TRUE);

-- Hourly disk rollups retain capacity and utilization trends without scanning raw chunks.
CREATE MATERIALIZED VIEW IF NOT EXISTS storage_usage_1h
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 hour', recorded_at) AS bucket,
       drive_id,
       avg(used_bytes)::double precision AS avg_used_bytes,
       max(capacity_bytes)::bigint AS max_capacity_bytes,
       avg(used_bytes::numeric / NULLIF(capacity_bytes, 0) * 100)::double precision AS avg_utilization_percent,
       max(read_bytes_per_second)::double precision AS peak_read_bytes_per_second,
       max(write_bytes_per_second)::double precision AS peak_write_bytes_per_second,
       count(*)::bigint AS sample_count
FROM storage_telemetry
GROUP BY bucket, drive_id
WITH NO DATA;
CREATE INDEX IF NOT EXISTS storage_usage_1h_bucket_idx ON storage_usage_1h (bucket DESC, drive_id);
SELECT add_continuous_aggregate_policy('storage_usage_1h',
    start_offset => INTERVAL '90 days', end_offset => INTERVAL '1 hour',
    schedule_interval => INTERVAL '1 hour', if_not_exists => TRUE);

-- Per-chain sync rollups support historical lag and node-health dashboards.
CREATE MATERIALIZED VIEW IF NOT EXISTS node_sync_status_5m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '5 minutes', observed_at) AS bucket,
       chain, status,
       count(*)::bigint AS sample_count,
       count(*)::bigint AS node_samples,
       avg(sync_lag_seconds)::double precision AS avg_sync_lag_seconds,
       max(sync_lag_seconds)::double precision AS max_sync_lag_seconds,
       max(current_height)::bigint AS max_current_height,
       max(target_height)::bigint AS max_target_height
FROM node_sync_telemetry
GROUP BY bucket, chain, status
WITH NO DATA;
CREATE INDEX IF NOT EXISTS node_sync_status_5m_bucket_idx ON node_sync_status_5m (bucket DESC, chain, status);
SELECT add_continuous_aggregate_policy('node_sync_status_5m',
    start_offset => INTERVAL '14 days', end_offset => INTERVAL '5 minutes',
    schedule_interval => INTERVAL '5 minutes', if_not_exists => TRUE);

-- Per-coin minute rollups preserve each active stream instead of blending coins together.
CREATE MATERIALIZED VIEW IF NOT EXISTS stream_coin_throughput_1m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 minute', recorded_at) AS bucket,
       direction, coin,
       avg(bytes_per_second)::double precision AS avg_bytes_per_second,
       max(bytes_per_second)::double precision AS peak_bytes_per_second,
       sum(bytes_count)::bigint AS bytes_total,
       count(*)::bigint AS sample_count
FROM stream_telemetry
GROUP BY bucket, direction, coin
WITH NO DATA;
CREATE INDEX IF NOT EXISTS stream_coin_throughput_1m_bucket_idx ON stream_coin_throughput_1m (bucket DESC, coin, direction);
SELECT add_continuous_aggregate_policy('stream_coin_throughput_1m',
    start_offset => INTERVAL '14 days', end_offset => INTERVAL '1 minute',
    schedule_interval => INTERVAL '1 minute', if_not_exists => TRUE);

-- Lightweight system health and sync-queue rollups for host/operations dashboards.
CREATE MATERIALIZED VIEW IF NOT EXISTS system_usage_5m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '5 minutes', recorded_at) AS bucket,
       host_id,
       avg(cpu_percent)::double precision AS avg_cpu_percent,
       max(cpu_percent)::double precision AS peak_cpu_percent,
       avg(memory_used_bytes)::double precision AS avg_memory_used_bytes,
       max(memory_total_bytes)::bigint AS max_memory_total_bytes,
       avg(load_1m)::double precision AS avg_load_1m,
       count(*)::bigint AS sample_count
FROM system_telemetry
GROUP BY bucket, host_id
WITH NO DATA;
CREATE INDEX IF NOT EXISTS system_usage_5m_bucket_idx ON system_usage_5m (bucket DESC, host_id);
SELECT add_continuous_aggregate_policy('system_usage_5m',
    start_offset => INTERVAL '14 days', end_offset => INTERVAL '5 minutes',
    schedule_interval => INTERVAL '5 minutes', if_not_exists => TRUE);

CREATE MATERIALIZED VIEW IF NOT EXISTS sync_queue_load_1m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 minute', recorded_at) AS bucket,
       queue_name,
       avg(queued_count)::double precision AS avg_queued_count,
       max(queued_count)::integer AS peak_queued_count,
       avg(active_count)::double precision AS avg_active_count,
       max(failed_count)::integer AS peak_failed_count,
       max(oldest_wait_seconds)::double precision AS max_oldest_wait_seconds,
       count(*)::bigint AS sample_count
FROM sync_queue_telemetry
GROUP BY bucket, queue_name
WITH NO DATA;
CREATE INDEX IF NOT EXISTS sync_queue_load_1m_bucket_idx ON sync_queue_load_1m (bucket DESC, queue_name);
SELECT add_continuous_aggregate_policy('sync_queue_load_1m',
    start_offset => INTERVAL '14 days', end_offset => INTERVAL '1 minute',
    schedule_interval => INTERVAL '1 minute', if_not_exists => TRUE);

-- Compress older raw chunks and retain a finite raw window; continuous aggregates preserve summaries.
ALTER TABLE stream_telemetry SET (timescaledb.compress, timescaledb.compress_segmentby = 'direction');
ALTER TABLE storage_telemetry SET (timescaledb.compress, timescaledb.compress_segmentby = 'drive_id');
ALTER TABLE node_sync_telemetry SET (timescaledb.compress, timescaledb.compress_segmentby = 'chain,node_id');
SELECT add_compression_policy('stream_telemetry', INTERVAL '7 days', if_not_exists => TRUE);
SELECT add_compression_policy('storage_telemetry', INTERVAL '7 days', if_not_exists => TRUE);
SELECT add_compression_policy('node_sync_telemetry', INTERVAL '7 days', if_not_exists => TRUE);
SELECT add_retention_policy('stream_telemetry', INTERVAL '90 days', if_not_exists => TRUE);
SELECT add_retention_policy('storage_telemetry', INTERVAL '365 days', if_not_exists => TRUE);
SELECT add_retention_policy('node_sync_telemetry', INTERVAL '90 days', if_not_exists => TRUE);
ALTER TABLE system_telemetry SET (timescaledb.compress, timescaledb.compress_segmentby = 'host_id');
ALTER TABLE sync_queue_telemetry SET (timescaledb.compress, timescaledb.compress_segmentby = 'queue_name');
SELECT add_compression_policy('system_telemetry', INTERVAL '7 days', if_not_exists => TRUE);
SELECT add_compression_policy('sync_queue_telemetry', INTERVAL '7 days', if_not_exists => TRUE);
SELECT add_retention_policy('system_telemetry', INTERVAL '90 days', if_not_exists => TRUE);
SELECT add_retention_policy('sync_queue_telemetry', INTERVAL '90 days', if_not_exists => TRUE);

-- Mutable dashboard inventory/configuration and durable control-plane outbox.
CREATE TABLE IF NOT EXISTS storage_clusters (
    cluster_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    cluster_type text NOT NULL,
    health text NOT NULL DEFAULT 'unknown',
    mount_path text NOT NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS storage_clusters_name_idx ON storage_clusters (name);
CREATE TABLE IF NOT EXISTS storage_cluster_drives (
    cluster_id uuid NOT NULL REFERENCES storage_clusters(cluster_id) ON DELETE CASCADE,
    drive_id uuid NOT NULL REFERENCES storage_drives(drive_id) ON DELETE CASCADE,
    PRIMARY KEY (cluster_id, drive_id)
);

CREATE TABLE IF NOT EXISTS network_topology_links (
    link_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id text NOT NULL,
    target_id text NOT NULL,
    link_type text NOT NULL,
    status text NOT NULL DEFAULT 'unknown',
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source_id, target_id, link_type)
);

CREATE TABLE IF NOT EXISTS operational_runbooks (
    runbook_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE,
    description text NOT NULL DEFAULT '',
    enabled boolean NOT NULL DEFAULT true,
    steps jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS operational_runbooks_enabled_idx ON operational_runbooks (enabled, name);

CREATE TABLE IF NOT EXISTS backup_runs (
    backup_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    command_id uuid UNIQUE,
    target_id text NOT NULL,
    backup_type text NOT NULL CHECK (backup_type IN ('full','incremental','snapshot')),
    status text NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled')),
    bytes_total bigint NOT NULL DEFAULT 0 CHECK (bytes_total >= 0),
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS backup_runs_status_time_idx ON backup_runs (status, started_at DESC);

CREATE TABLE IF NOT EXISTS dashboard_commands (
    command_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    command_type text NOT NULL CHECK (command_type IN (
      'sync.pause','sync.resume','sync.retry','node.drain','cluster.scrub',
      'cluster.rebalance','backup.start','runbook.execute'
    )),
    target_agent text NOT NULL,
    target_id text,
    args jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','succeeded','failed','cancelled')),
    idempotency_key text NOT NULL UNIQUE,
    claimed_by text,
    lease_expires_at timestamptz,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    result jsonb NOT NULL DEFAULT '{}'::jsonb,
    detail text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dashboard_commands_pending_idx ON dashboard_commands (created_at, command_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS dashboard_commands_target_idx ON dashboard_commands (target_agent, status, created_at DESC);
