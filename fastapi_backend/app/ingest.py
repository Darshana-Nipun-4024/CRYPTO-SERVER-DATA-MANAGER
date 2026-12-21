from __future__ import annotations

import asyncio
import logging
from collections import Counter
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

import asyncpg

from .schemas import AlertSample, NodeSyncSample, StorageSample, StreamSample, SyncQueueSample, SystemSample, TelemetryBatch
from .settings import settings

logger = logging.getLogger(__name__)
Publisher = Callable[[dict[str, Any]], Awaitable[None]]


class IngestQueueFull(Exception):
    """Raised when the bounded ingest queue cannot accept a complete request."""


class BatchIngestor:
    def __init__(self, pool: asyncpg.Pool, publisher: Publisher) -> None:
        self.pool = pool
        self.publisher = publisher
        self.queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue(maxsize=settings.ingest_queue_size)
        self.worker: asyncio.Task | None = None
        self.stopping = False
        self.failed_attempts = 0
        self.persisted_records = 0
        self.last_error: str | None = None

    def start(self) -> None:
        if self.worker is None:
            self.worker = asyncio.create_task(self._run(), name="telemetry-batch-writer")

    def health(self) -> dict[str, int | str | None]:
        return {
            "queued_records": self.queue.qsize(),
            "queue_capacity": settings.ingest_queue_size,
            "persisted_records": self.persisted_records,
            "failed_attempts": self.failed_attempts,
            "last_error": self.last_error,
        }

    async def enqueue(self, batch: TelemetryBatch) -> dict[str, int]:
        records: list[tuple[str, Any]] = []
        for key, values in (
            ("storage", batch.storage),
            ("streams", batch.streams),
            ("node_sync", batch.node_sync),
            ("system", batch.system),
            ("sync_queue", batch.sync_queue),
            ("alerts", batch.alerts),
        ):
            records.extend((key, record) for record in values)
        if self.stopping:
            raise IngestQueueFull("ingest service is shutting down")
        if self.queue.qsize() + len(records) > self.queue.maxsize:
            raise IngestQueueFull("ingest queue is full; retry with backoff")

        counts = Counter()
        for kind, record in records:
            self.queue.put_nowait((kind, record))
            counts[kind] += 1
        return dict(counts)

    async def stop(self) -> None:
        self.stopping = True
        if not self.worker:
            return
        try:
            await asyncio.wait_for(self.queue.join(), timeout=settings.ingest_shutdown_timeout_seconds)
        except TimeoutError:
            logger.error("Timed out draining telemetry queue; %d records remain queued", self.queue.qsize())
        self.worker.cancel()
        try:
            await self.worker
        except asyncio.CancelledError:
            pass
        self.worker = None

    async def _run(self) -> None:
        while True:
            if self.stopping and self.queue.empty():
                return
            try:
                first = await asyncio.wait_for(self.queue.get(), timeout=0.5)
            except TimeoutError:
                continue
            batch = [first]
            deadline = asyncio.get_running_loop().time() + settings.ingest_batch_wait_ms / 1000
            while len(batch) < settings.ingest_batch_size:
                remaining = deadline - asyncio.get_running_loop().time()
                if remaining <= 0:
                    break
                try:
                    batch.append(await asyncio.wait_for(self.queue.get(), timeout=remaining))
                except TimeoutError:
                    break

            delay = 0.25
            try:
                while True:
                    try:
                        await self._persist(batch)
                        break
                    except Exception as exc:
                        self.failed_attempts += 1
                        self.last_error = str(exc)[:500]
                        logger.exception("Telemetry batch insert failed; retrying %d records", len(batch))
                        await asyncio.sleep(delay)
                        delay = min(delay * 2, 15.0)
            except asyncio.CancelledError:
                for _ in batch:
                    self.queue.task_done()
                raise
            for _ in batch:
                self.queue.task_done()

    async def _persist(self, batch: list[tuple[str, Any]]) -> None:
        grouped: dict[str, list[Any]] = {
            "storage": [], "streams": [], "node_sync": [], "system": [], "sync_queue": [], "alerts": []
        }
        for kind, record in batch:
            grouped[kind].append(record)
        now = datetime.now(timezone.utc)
        async with self.pool.acquire() as connection:
            async with connection.transaction():
                if grouped["storage"]:
                    await self._write_storage(connection, grouped["storage"])
                if grouped["streams"]:
                    await self._write_streams(connection, grouped["streams"])
                if grouped["node_sync"]:
                    await self._write_sync(connection, grouped["node_sync"])
                if grouped["system"]:
                    await self._write_system(connection, grouped["system"])
                if grouped["sync_queue"]:
                    await self._write_sync_queue(connection, grouped["sync_queue"])
                if grouped["alerts"]:
                    await self._write_alerts(connection, grouped["alerts"])
        self.persisted_records += len(batch)
        self.last_error = None
        event = {
            "type": "telemetry_batch",
            "recorded_at": now.isoformat(),
            "data": {
                key: [record.model_dump(mode="json") for record in values]
                for key, values in grouped.items()
                if values
            },
        }
        try:
            await self.publisher(event)
        except Exception:
            logger.exception("Could not publish committed telemetry batch to WebSocket clients")

    @staticmethod
    async def _write_storage(connection: asyncpg.Connection, rows: list[StorageSample]) -> None:
        rows = list({(row.drive_id, row.sampled_at): row for row in rows}.values())
        drives: dict[Any, tuple[str, str, datetime]] = {}
        for row in rows:
            drives[row.drive_id] = (row.drive_name, row.mount_path, row.sampled_at)
        await connection.executemany(
            """
            INSERT INTO storage_drives (drive_id, name, mount_path, updated_at)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (drive_id) DO UPDATE SET
              name = EXCLUDED.name, mount_path = EXCLUDED.mount_path, updated_at = EXCLUDED.updated_at
            """,
            [(drive_id, name, mount_path, updated_at) for drive_id, (name, mount_path, updated_at) in drives.items()],
        )
        await connection.execute(
            """
            CREATE TEMP TABLE IF NOT EXISTS stage_storage (
              drive_id uuid, recorded_at timestamptz, capacity_bytes bigint, used_bytes bigint,
              read_bytes_per_second double precision, write_bytes_per_second double precision
            ) ON COMMIT DELETE ROWS
            """
        )
        await connection.copy_records_to_table(
            "stage_storage",
            records=[(r.drive_id, r.sampled_at, r.capacity_bytes, r.used_bytes, r.read_bytes_per_second, r.write_bytes_per_second) for r in rows],
            columns=["drive_id", "recorded_at", "capacity_bytes", "used_bytes", "read_bytes_per_second", "write_bytes_per_second"],
        )
        await connection.execute(
            """
            INSERT INTO storage_telemetry
              (drive_id, recorded_at, capacity_bytes, used_bytes, read_bytes_per_second, write_bytes_per_second)
            SELECT DISTINCT ON (drive_id, recorded_at)
              drive_id, recorded_at, capacity_bytes, used_bytes, read_bytes_per_second, write_bytes_per_second
            FROM stage_storage ORDER BY drive_id, recorded_at
            ON CONFLICT (drive_id, recorded_at) DO UPDATE SET
              capacity_bytes = EXCLUDED.capacity_bytes, used_bytes = EXCLUDED.used_bytes,
              read_bytes_per_second = EXCLUDED.read_bytes_per_second,
              write_bytes_per_second = EXCLUDED.write_bytes_per_second
            """
        )

    @staticmethod
    async def _write_streams(connection: asyncpg.Connection, rows: list[StreamSample]) -> None:
        await connection.execute(
            """
            CREATE TEMP TABLE IF NOT EXISTS stage_streams (
              recorded_at timestamptz, direction text, coin text, bytes_per_second double precision, bytes_count bigint
            ) ON COMMIT DELETE ROWS
            """
        )
        await connection.copy_records_to_table(
            "stage_streams",
            records=[(r.recorded_at, r.direction.value, r.coin, r.bytes_per_second, r.bytes_count) for r in rows],
            columns=["recorded_at", "direction", "coin", "bytes_per_second", "bytes_count"],
        )
        await connection.execute(
            """
            INSERT INTO stream_telemetry (recorded_at, direction, coin, bytes_per_second, bytes_count)
            SELECT recorded_at, direction, coin, bytes_per_second, bytes_count FROM stage_streams
            """
        )

    @staticmethod
    async def _write_sync(connection: asyncpg.Connection, rows: list[NodeSyncSample]) -> None:
        await connection.execute(
            """
            CREATE TEMP TABLE IF NOT EXISTS stage_node_sync (
              observed_at timestamptz, node_id text, chain text, status text,
              current_height bigint, target_height bigint, peer_count integer, sync_lag_seconds double precision
            ) ON COMMIT DELETE ROWS
            """
        )
        await connection.copy_records_to_table(
            "stage_node_sync",
            records=[(r.observed_at, r.node_id, r.chain, r.status.value, r.current_height, r.target_height, r.peer_count, r.sync_lag_seconds) for r in rows],
            columns=["observed_at", "node_id", "chain", "status", "current_height", "target_height", "peer_count", "sync_lag_seconds"],
        )
        await connection.execute(
            """
            INSERT INTO node_sync_telemetry
              (observed_at, node_id, chain, status, current_height, target_height, peer_count, sync_lag_seconds)
            SELECT observed_at, node_id, chain, status, current_height, target_height, peer_count, sync_lag_seconds
            FROM stage_node_sync
            """
        )

    @staticmethod
    async def _write_system(connection: asyncpg.Connection, rows: list[SystemSample]) -> None:
        await connection.execute(
            """
            CREATE TEMP TABLE IF NOT EXISTS stage_system (
              recorded_at timestamptz, host_id text, cpu_percent double precision,
              memory_total_bytes bigint, memory_used_bytes bigint, load_1m double precision
            ) ON COMMIT DELETE ROWS
            """
        )
        await connection.copy_records_to_table(
            "stage_system",
            records=[(r.sampled_at, r.host_id, r.cpu_percent, r.memory_total_bytes, r.memory_used_bytes, r.load_1m) for r in rows],
            columns=["recorded_at", "host_id", "cpu_percent", "memory_total_bytes", "memory_used_bytes", "load_1m"],
        )
        await connection.execute(
            """
            INSERT INTO system_telemetry
              (recorded_at, host_id, cpu_percent, memory_total_bytes, memory_used_bytes, load_1m)
            SELECT DISTINCT ON (recorded_at, host_id)
              recorded_at, host_id, cpu_percent, memory_total_bytes, memory_used_bytes, load_1m
            FROM stage_system ORDER BY recorded_at, host_id
            ON CONFLICT (recorded_at, host_id) DO UPDATE SET
              cpu_percent = EXCLUDED.cpu_percent, memory_total_bytes = EXCLUDED.memory_total_bytes,
              memory_used_bytes = EXCLUDED.memory_used_bytes, load_1m = EXCLUDED.load_1m
            """
        )

    @staticmethod
    async def _write_sync_queue(connection: asyncpg.Connection, rows: list[SyncQueueSample]) -> None:
        await connection.execute(
            """
            CREATE TEMP TABLE IF NOT EXISTS stage_sync_queue (
              recorded_at timestamptz, queue_name text, queued_count integer, active_count integer,
              failed_count integer, oldest_wait_seconds double precision
            ) ON COMMIT DELETE ROWS
            """
        )
        await connection.copy_records_to_table(
            "stage_sync_queue",
            records=[(r.sampled_at, r.queue_name, r.queued_count, r.active_count, r.failed_count, r.oldest_wait_seconds) for r in rows],
            columns=["recorded_at", "queue_name", "queued_count", "active_count", "failed_count", "oldest_wait_seconds"],
        )
        await connection.execute(
            """
            INSERT INTO sync_queue_telemetry
              (recorded_at, queue_name, queued_count, active_count, failed_count, oldest_wait_seconds)
            SELECT DISTINCT ON (recorded_at, queue_name)
              recorded_at, queue_name, queued_count, active_count, failed_count, oldest_wait_seconds
            FROM stage_sync_queue ORDER BY recorded_at, queue_name
            ON CONFLICT (recorded_at, queue_name) DO UPDATE SET
              queued_count = EXCLUDED.queued_count, active_count = EXCLUDED.active_count,
              failed_count = EXCLUDED.failed_count, oldest_wait_seconds = EXCLUDED.oldest_wait_seconds
            """
        )

    @staticmethod
    async def _write_alerts(connection: asyncpg.Connection, rows: list[AlertSample]) -> None:
        await connection.executemany(
            """
            INSERT INTO telemetry_alerts
              (alert_id, severity, source, title, details, occurred_at, acknowledged_at, resolved_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (alert_id) DO UPDATE SET
              severity = EXCLUDED.severity, source = EXCLUDED.source, title = EXCLUDED.title,
              details = EXCLUDED.details, acknowledged_at = EXCLUDED.acknowledged_at,
              resolved_at = EXCLUDED.resolved_at
            """,
            [
                (
                    row.alert_id,
                    row.severity.value,
                    row.source,
                    row.title,
                    row.details,
                    row.occurred_at,
                    row.occurred_at if row.acknowledged else None,
                    row.occurred_at if row.resolved else None,
                )
                for row in rows
            ],
        )
