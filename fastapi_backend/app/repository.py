from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

import asyncpg


async def fetch_overview(pool: asyncpg.Pool) -> dict:
    storage_query = pool.fetchrow(
        """
        SELECT count(*)::int AS drive_count,
               COALESCE(sum(capacity_bytes), 0)::bigint AS total_capacity_bytes,
               COALESCE(sum(used_bytes), 0)::bigint AS total_used_bytes,
               COALESCE(sum(read_bytes_per_second), 0)::double precision AS read_bytes_per_second,
               COALESCE(sum(write_bytes_per_second), 0)::double precision AS write_bytes_per_second
        FROM (
          SELECT DISTINCT ON (drive_id) drive_id, capacity_bytes, used_bytes,
                 read_bytes_per_second, write_bytes_per_second
          FROM storage_telemetry
          WHERE recorded_at > now() - interval '10 minutes'
          ORDER BY drive_id, recorded_at DESC
        ) latest
        """
    )
    streams_query = pool.fetch(
        """
        SELECT direction, sum(bytes_per_second)::double precision AS bytes_per_second
        FROM (
          SELECT DISTINCT ON (direction, coin) direction, coin, bytes_per_second
          FROM stream_telemetry
          WHERE recorded_at > now() - interval '5 minutes'
          ORDER BY direction, coin, recorded_at DESC
        ) latest_by_coin
        GROUP BY direction
        """
    )
    sync_query = pool.fetchrow(
        """
        SELECT count(*)::int AS node_chain_count,
               count(*) FILTER (WHERE status = 'synced')::int AS synced_count,
               count(*) FILTER (WHERE status = 'syncing')::int AS syncing_count,
               count(*) FILTER (WHERE status IN ('stalled','offline','error'))::int AS unhealthy_count,
               COALESCE(max(sync_lag_seconds), 0)::double precision AS max_sync_lag_seconds
        FROM (
          SELECT DISTINCT ON (node_id, chain) node_id, chain, status, sync_lag_seconds
          FROM node_sync_telemetry
          WHERE observed_at > now() - interval '10 minutes'
          ORDER BY node_id, chain, observed_at DESC
        ) latest
        """
    )
    alerts_query = pool.fetchrow(
        """
        SELECT count(*) FILTER (WHERE resolved_at IS NULL)::int AS open_count,
               count(*) FILTER (WHERE resolved_at IS NULL AND severity = 'critical')::int AS critical_count
        FROM telemetry_alerts
        """
    )
    storage, stream_rows, sync, alerts = await _gather(storage_query, streams_query, sync_query, alerts_query)
    total_capacity = storage["total_capacity_bytes"]
    total_used = storage["total_used_bytes"]
    stream_values = {row["direction"]: row["bytes_per_second"] for row in stream_rows}
    return {
        "storage": {
            "drive_count": storage["drive_count"],
            "total_capacity_bytes": total_capacity,
            "total_used_bytes": total_used,
            "free_bytes": max(0, total_capacity - total_used),
            "utilization_percent": round(total_used / total_capacity * 100, 2) if total_capacity else 0,
        },
        "streams": {
            "ingest_bytes_per_second": stream_values.get("ingest", 0),
            "egress_bytes_per_second": stream_values.get("egress", 0),
            "combined_bytes_per_second": sum(row["bytes_per_second"] for row in stream_rows),
            "read_bytes_per_second": storage["read_bytes_per_second"],
            "write_bytes_per_second": storage["write_bytes_per_second"],
        },
        "sync": dict(sync),
        "alerts": dict(alerts),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


async def _gather(*awaitables):
    import asyncio

    return await asyncio.gather(*awaitables)


async def fetch_storage_drives(pool: asyncpg.Pool) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT d.drive_id, d.name, d.mount_path, d.updated_at,
               latest.capacity_bytes, latest.used_bytes,
               GREATEST(latest.capacity_bytes - latest.used_bytes, 0)::bigint AS free_bytes,
               CASE WHEN latest.capacity_bytes > 0
                 THEN round(latest.used_bytes::numeric / latest.capacity_bytes * 100, 2)
                 ELSE 0 END AS utilization_percent,
               latest.read_bytes_per_second, latest.write_bytes_per_second, latest.recorded_at
        FROM storage_drives d
        LEFT JOIN LATERAL (
          SELECT capacity_bytes, used_bytes, read_bytes_per_second, write_bytes_per_second, recorded_at
          FROM storage_telemetry s WHERE s.drive_id = d.drive_id
          ORDER BY recorded_at DESC LIMIT 1
        ) latest ON true
        ORDER BY d.name, d.drive_id
        """
    )


async def fetch_streams(pool: asyncpg.Pool) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT direction, coin, bytes_per_second, bytes_count, recorded_at
        FROM (
          SELECT DISTINCT ON (direction, coin)
                 direction, coin, bytes_per_second, bytes_count, recorded_at
          FROM stream_telemetry
          WHERE recorded_at > now() - interval '5 minutes'
          ORDER BY direction, coin, recorded_at DESC
        ) latest
        ORDER BY recorded_at DESC
        LIMIT 500
        """
    )


async def fetch_stream_history(pool: asyncpg.Pool, since: datetime) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT bucket, direction, coin, avg_bytes_per_second, peak_bytes_per_second,
               bytes_total, sample_count
        FROM stream_coin_throughput_1m
        WHERE bucket >= $1
        ORDER BY bucket, coin, direction
        """,
        since,
    )


async def fetch_storage_history(
    pool: asyncpg.Pool, since: datetime, drive_id: UUID | None = None
) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT bucket, drive_id, avg_used_bytes, max_capacity_bytes,
               avg_utilization_percent, peak_read_bytes_per_second, peak_write_bytes_per_second
        FROM storage_usage_1h
        WHERE bucket >= $1 AND ($2::uuid IS NULL OR drive_id = $2)
        ORDER BY bucket, drive_id
        """,
        since,
        drive_id,
    )


async def fetch_sync_history(pool: asyncpg.Pool, since: datetime) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT bucket, chain, status, sample_count, node_samples,
               avg_sync_lag_seconds, max_sync_lag_seconds,
               max_current_height, max_target_height
        FROM node_sync_status_5m
        WHERE bucket >= $1
        ORDER BY bucket, chain, status
        """,
        since,
    )


async def fetch_latest_sync(pool: asyncpg.Pool) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT DISTINCT ON (node_id, chain)
               node_id, chain, status, current_height, target_height, peer_count,
               sync_lag_seconds, observed_at
        FROM node_sync_telemetry
        WHERE observed_at > now() - interval '1 day'
        ORDER BY node_id, chain, observed_at DESC
        """
    )


async def fetch_system_current(pool: asyncpg.Pool) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT DISTINCT ON (host_id) host_id, cpu_percent, memory_total_bytes,
               memory_used_bytes, load_1m, recorded_at
        FROM system_telemetry
        WHERE recorded_at > now() - interval '10 minutes'
        ORDER BY host_id, recorded_at DESC
        """
    )


async def fetch_system_history(pool: asyncpg.Pool, since: datetime) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT bucket, host_id, avg_cpu_percent, peak_cpu_percent,
               avg_memory_used_bytes, max_memory_total_bytes, avg_load_1m, sample_count
        FROM system_usage_5m WHERE bucket >= $1
        ORDER BY bucket, host_id
        """,
        since,
    )


async def fetch_sync_queue_current(pool: asyncpg.Pool) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT DISTINCT ON (queue_name) queue_name, queued_count, active_count,
               failed_count, oldest_wait_seconds, recorded_at
        FROM sync_queue_telemetry
        WHERE recorded_at > now() - interval '10 minutes'
        ORDER BY queue_name, recorded_at DESC
        """
    )


async def fetch_sync_queue_history(pool: asyncpg.Pool, since: datetime) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT bucket, queue_name, avg_queued_count, peak_queued_count,
               avg_active_count, peak_failed_count, max_oldest_wait_seconds, sample_count
        FROM sync_queue_load_1m WHERE bucket >= $1
        ORDER BY bucket, queue_name
        """,
        since,
    )


async def fetch_alerts(pool: asyncpg.Pool, *, active_only: bool, limit: int) -> list[asyncpg.Record]:
    return await pool.fetch(
        """
        SELECT alert_id, severity, source, title, details,
               (acknowledged_at IS NOT NULL) AS acknowledged,
               (resolved_at IS NOT NULL) AS resolved,
               occurred_at, acknowledged_at, resolved_at
        FROM telemetry_alerts
        WHERE (NOT $1::boolean OR resolved_at IS NULL)
        ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                 occurred_at DESC
        LIMIT $2
        """,
        active_only,
        limit,
    )
