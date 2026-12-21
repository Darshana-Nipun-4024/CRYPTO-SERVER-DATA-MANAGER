-- TimescaleDB hypertable schema for CSDM host, node, and coin-stream telemetry.
-- Compatible with PostgreSQL 14+ and TimescaleDB 2.x.
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- Host-level CPU and memory samples.
CREATE TABLE IF NOT EXISTS system_resource_metrics (
    recorded_at              timestamptz NOT NULL DEFAULT now(),
    host_id                  text        NOT NULL,
    cpu_percent              double precision NOT NULL CHECK (cpu_percent BETWEEN 0 AND 100),
    load_1m                   double precision NOT NULL DEFAULT 0 CHECK (load_1m >= 0),
    memory_total_bytes       bigint      NOT NULL CHECK (memory_total_bytes > 0),
    memory_used_bytes        bigint      NOT NULL CHECK (memory_used_bytes >= 0 AND memory_used_bytes <= memory_total_bytes),
    memory_available_bytes   bigint      NOT NULL CHECK (memory_available_bytes >= 0 AND memory_available_bytes <= memory_total_bytes),
    swap_total_bytes         bigint      NOT NULL DEFAULT 0 CHECK (swap_total_bytes >= 0),
    swap_used_bytes          bigint      NOT NULL DEFAULT 0 CHECK (swap_used_bytes >= 0 AND swap_used_bytes <= swap_total_bytes),
    PRIMARY KEY (recorded_at, host_id)
);
SELECT create_hypertable(
    'system_resource_metrics', 'recorded_at',
    chunk_time_interval => INTERVAL '1 day', if_not_exists => TRUE
);
CREATE INDEX IF NOT EXISTS system_resource_metrics_host_time_idx
    ON system_resource_metrics (host_id, recorded_at DESC);

-- Per-device disk throughput and operation rates; one sample per host/device/time.
CREATE TABLE IF NOT EXISTS disk_io_metrics (
    recorded_at              timestamptz NOT NULL DEFAULT now(),
    host_id                  text        NOT NULL,
    device_id                text        NOT NULL,
    mount_path               text        NOT NULL DEFAULT '',
    read_bytes_per_second    double precision NOT NULL DEFAULT 0 CHECK (read_bytes_per_second >= 0),
    write_bytes_per_second   double precision NOT NULL DEFAULT 0 CHECK (write_bytes_per_second >= 0),
    read_ops_per_second      double precision NOT NULL DEFAULT 0 CHECK (read_ops_per_second >= 0),
    write_ops_per_second     double precision NOT NULL DEFAULT 0 CHECK (write_ops_per_second >= 0),
    PRIMARY KEY (recorded_at, host_id, device_id)
);
SELECT create_hypertable(
    'disk_io_metrics', 'recorded_at',
    chunk_time_interval => INTERVAL '1 day', if_not_exists => TRUE
);
CREATE INDEX IF NOT EXISTS disk_io_metrics_host_device_time_idx
    ON disk_io_metrics (host_id, device_id, recorded_at DESC);

-- Per-interface network throughput and packet/error counters.
CREATE TABLE IF NOT EXISTS network_io_metrics (
    recorded_at              timestamptz NOT NULL DEFAULT now(),
    host_id                  text        NOT NULL,
    interface_id             text        NOT NULL,
    receive_bytes_per_second double precision NOT NULL DEFAULT 0 CHECK (receive_bytes_per_second >= 0),
    transmit_bytes_per_second double precision NOT NULL DEFAULT 0 CHECK (transmit_bytes_per_second >= 0),
    receive_packets_per_second double precision NOT NULL DEFAULT 0 CHECK (receive_packets_per_second >= 0),
    transmit_packets_per_second double precision NOT NULL DEFAULT 0 CHECK (transmit_packets_per_second >= 0),
    receive_errors_per_second double precision NOT NULL DEFAULT 0 CHECK (receive_errors_per_second >= 0),
    transmit_errors_per_second double precision NOT NULL DEFAULT 0 CHECK (transmit_errors_per_second >= 0),
    receive_drops_per_second double precision NOT NULL DEFAULT 0 CHECK (receive_drops_per_second >= 0),
    transmit_drops_per_second double precision NOT NULL DEFAULT 0 CHECK (transmit_drops_per_second >= 0),
    PRIMARY KEY (recorded_at, host_id, interface_id)
);
SELECT create_hypertable(
    'network_io_metrics', 'recorded_at',
    chunk_time_interval => INTERVAL '1 day', if_not_exists => TRUE
);
CREATE INDEX IF NOT EXISTS network_io_metrics_host_interface_time_idx
    ON network_io_metrics (host_id, interface_id, recorded_at DESC);

-- Individual blockchain node health and synchronization state.
CREATE TABLE IF NOT EXISTS node_status_metrics (
    recorded_at              timestamptz NOT NULL DEFAULT now(),
    node_id                  text        NOT NULL,
    chain                    text        NOT NULL,
    status                   text        NOT NULL CHECK (status IN ('syncing', 'synced', 'stalled', 'offline', 'error')),
    current_height           bigint      NOT NULL DEFAULT 0 CHECK (current_height >= 0),
    target_height            bigint      NOT NULL DEFAULT 0 CHECK (target_height >= 0),
    peer_count               integer     NOT NULL DEFAULT 0 CHECK (peer_count >= 0),
    sync_lag_seconds         double precision NOT NULL DEFAULT 0 CHECK (sync_lag_seconds >= 0),
    PRIMARY KEY (recorded_at, node_id, chain),
    CHECK (target_height >= current_height OR status <> 'syncing')
);
SELECT create_hypertable(
    'node_status_metrics', 'recorded_at',
    chunk_time_interval => INTERVAL '1 day', if_not_exists => TRUE
);
CREATE INDEX IF NOT EXISTS node_status_metrics_node_chain_time_idx
    ON node_status_metrics (node_id, chain, recorded_at DESC);
CREATE INDEX IF NOT EXISTS node_status_metrics_status_time_idx
    ON node_status_metrics (status, recorded_at DESC);

-- Per-coin, per-direction active stream speeds. Rates are bytes per second.
CREATE TABLE IF NOT EXISTS active_coin_stream_speeds (
    recorded_at              timestamptz NOT NULL DEFAULT now(),
    coin                     text        NOT NULL,
    direction                text        NOT NULL CHECK (direction IN ('ingest', 'egress')),
    bytes_per_second         double precision NOT NULL CHECK (bytes_per_second >= 0),
    bytes_count              bigint      NOT NULL DEFAULT 0 CHECK (bytes_count >= 0),
    active_connections       integer     NOT NULL DEFAULT 0 CHECK (active_connections >= 0),
    is_active                boolean     NOT NULL DEFAULT true,
    PRIMARY KEY (recorded_at, coin, direction)
);
SELECT create_hypertable(
    'active_coin_stream_speeds', 'recorded_at',
    chunk_time_interval => INTERVAL '1 day', if_not_exists => TRUE
);
CREATE INDEX IF NOT EXISTS active_coin_stream_speeds_coin_direction_time_idx
    ON active_coin_stream_speeds (coin, direction, recorded_at DESC);
CREATE INDEX IF NOT EXISTS active_coin_stream_speeds_time_idx
    ON active_coin_stream_speeds (recorded_at DESC);
