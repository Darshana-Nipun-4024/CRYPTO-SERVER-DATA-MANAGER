from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone
import logging
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.encoders import jsonable_encoder

from .ingest import IngestQueueFull
from .repository import (
    fetch_alerts,
    fetch_latest_sync,
    fetch_overview,
    fetch_storage_drives,
    fetch_storage_history,
    fetch_stream_history,
    fetch_sync_history,
    fetch_streams,
    fetch_system_current,
    fetch_system_history,
    fetch_sync_queue_current,
    fetch_sync_queue_history,
)
from .runtime_config import RuntimeConfig, validate_database_url
from .schemas import AlertUpdate, TelemetryBatch
from .security import require_api_token
from .settings import settings
from .settings_schemas import RuntimeConfigUpdate

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_token)])


def _pool(request: Request) -> asyncpg.Pool:
    pool = getattr(request.app.state, "pool", None)
    if pool is None:
        raise HTTPException(status_code=503, detail="Telemetry database is not ready")
    return pool


@router.get("/settings")
async def get_runtime_settings(request: Request) -> dict:
    runtime_config: RuntimeConfig = getattr(
        request.app.state, "runtime_config", RuntimeConfig.from_environment()
    )
    config_store = getattr(request.app.state, "config_store", None)
    return {
        "data": runtime_config.public_view(),
        "credential_updates_enabled": bool(config_store and config_store.key),
        "environment_managed": not bool(config_store and config_store.key),
    }


@router.patch("/settings")
async def update_runtime_settings(update: RuntimeConfigUpdate, request: Request) -> dict:
    config_store = getattr(request.app.state, "config_store", None)
    current: RuntimeConfig = getattr(
        request.app.state, "runtime_config", RuntimeConfig.from_environment()
    )
    if config_store is None or not config_store.key:
        raise HTTPException(
            status_code=503,
            detail="Runtime credential updates are disabled; configure CONFIG_ENCRYPTION_KEY and persistent storage",
        )

    minimum = update.pool_min_size if update.pool_min_size is not None else current.pool_min_size
    maximum = update.pool_max_size if update.pool_max_size is not None else current.pool_max_size
    if minimum > maximum:
        raise HTTPException(status_code=422, detail="pool_min_size cannot exceed pool_max_size")
    new_token = update.api_token if update.api_token is not None else current.api_token
    if settings.environment == "production" and len(new_token) < 32:
        raise HTTPException(status_code=422, detail="Production API tokens must contain at least 32 characters")
    database_url = current.database_url
    if update.timescaledb_url is not None:
        try:
            database_url = validate_database_url(update.timescaledb_url)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    proposed = RuntimeConfig(
        database_url=database_url,
        api_token=new_token,
        pool_min_size=minimum,
        pool_max_size=maximum,
    )
    pool_changed = (
        proposed.database_url != current.database_url
        or proposed.pool_min_size != current.pool_min_size
        or proposed.pool_max_size != current.pool_max_size
    )
    new_pool = None
    if pool_changed:
        try:
            new_pool = await asyncpg.create_pool(
                dsn=proposed.database_url,
                min_size=proposed.pool_min_size,
                max_size=proposed.pool_max_size,
                command_timeout=settings.pool_command_timeout,
                statement_cache_size=settings.statement_cache_size,
                server_settings={"application_name": "csdm-fastapi-telemetry"},
            )
            extension_version = await new_pool.fetchval(
                "SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'"
            )
            schema_present = await new_pool.fetchval(
                """
                SELECT to_regclass('public.storage_telemetry') IS NOT NULL
                   AND to_regclass('public.stream_telemetry') IS NOT NULL
                   AND to_regclass('public.node_sync_telemetry') IS NOT NULL
                   AND to_regclass('public.telemetry_alerts') IS NOT NULL
                   AND to_regclass('public.system_telemetry') IS NOT NULL
                   AND to_regclass('public.sync_queue_telemetry') IS NOT NULL
                   AND to_regclass('public.storage_clusters') IS NOT NULL
                   AND to_regclass('public.storage_cluster_drives') IS NOT NULL
                   AND to_regclass('public.network_topology_links') IS NOT NULL
                   AND to_regclass('public.operational_runbooks') IS NOT NULL
                   AND to_regclass('public.backup_runs') IS NOT NULL
                   AND to_regclass('public.dashboard_commands') IS NOT NULL
                   AND to_regclass('public.stream_throughput_1m') IS NOT NULL
                   AND to_regclass('public.stream_coin_throughput_1m') IS NOT NULL
                   AND to_regclass('public.system_usage_5m') IS NOT NULL
                   AND to_regclass('public.sync_queue_load_1m') IS NOT NULL
                   AND to_regclass('public.storage_usage_1h') IS NOT NULL
                   AND to_regclass('public.node_sync_status_5m') IS NOT NULL
                """
            )
            if not extension_version or not schema_present:
                raise ValueError("Database is reachable but the TimescaleDB telemetry schema is missing")
        except ValueError as exc:
            if new_pool is not None:
                await new_pool.close()
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            if new_pool is not None:
                await new_pool.close()
            logger.warning("Rejected runtime database configuration after connection check failed")
            raise HTTPException(status_code=422, detail="Could not connect to the configured TimescaleDB schema") from exc

    try:
        config_store.save(proposed)
    except Exception as exc:
        if new_pool is not None:
            await new_pool.close()
        logger.exception("Could not persist encrypted runtime configuration")
        raise HTTPException(status_code=503, detail="Could not securely persist runtime configuration") from exc

    request.app.state.runtime_config = proposed
    if new_pool is not None:
        old_pool = getattr(request.app.state, "pool", None)
        request.app.state.pool = new_pool
        if old_pool is not None:
            await old_pool.close()
    return {
        "data": proposed.public_view(),
        "credential_updates_enabled": True,
        "environment_managed": False,
        "message": "Settings saved and applied immediately",
    }


@router.get("/telemetry/overview")
async def telemetry_overview(request: Request) -> dict:
    return await fetch_overview(_pool(request))


@router.get("/storage/drives")
async def storage_drives(request: Request) -> dict:
    rows = await fetch_storage_drives(_pool(request))
    return {"data": [dict(row) for row in rows], "count": len(rows)}


@router.get("/storage/history")
async def storage_history(
    request: Request,
    hours: int = Query(default=168, ge=1, le=8760),
    drive_id: UUID | None = None,
) -> dict:
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    rows = await fetch_storage_history(_pool(request), since, drive_id)
    return {"data": [dict(row) for row in rows], "hours": hours, "from": since.isoformat()}


@router.get("/streams/current")
async def current_streams(request: Request) -> dict:
    rows = await fetch_streams(_pool(request))
    latest_by_coin = {}
    for row in rows:
        latest_by_coin.setdefault((row["direction"], row["coin"]), dict(row))
    current = {}
    for direction in ("ingest", "egress"):
        direction_rows = [row for (sample_direction, _coin), row in latest_by_coin.items() if sample_direction == direction]
        current[direction] = {
            "direction": direction,
            "bytes_per_second": sum(row["bytes_per_second"] for row in direction_rows),
            "recorded_at": max((row["recorded_at"] for row in direction_rows), default=None),
        }
    return {
        "current": current,
        "by_coin": list(latest_by_coin.values()),
        "recent_samples": [dict(row) for row in rows],
    }


@router.get("/streams/history")
async def stream_history(
    request: Request,
    hours: int = Query(default=24, ge=1, le=2160),
) -> dict:
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    rows = await fetch_stream_history(_pool(request), since)
    return {"data": [dict(row) for row in rows], "hours": hours, "from": since.isoformat()}


@router.get("/system/current")
async def system_current(request: Request) -> dict:
    rows = await fetch_system_current(_pool(request))
    return {"data": [dict(row) for row in rows], "count": len(rows)}


@router.get("/system/history")
async def system_history(
    request: Request,
    hours: int = Query(default=24, ge=1, le=336),
) -> dict:
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    rows = await fetch_system_history(_pool(request), since)
    return {"data": [dict(row) for row in rows], "hours": hours, "from": since.isoformat()}


@router.get("/sync/queue/current")
async def sync_queue_current(request: Request) -> dict:
    rows = await fetch_sync_queue_current(_pool(request))
    return {"data": [dict(row) for row in rows], "count": len(rows)}


@router.get("/sync/queue/history")
async def sync_queue_history(
    request: Request,
    hours: int = Query(default=24, ge=1, le=336),
) -> dict:
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    rows = await fetch_sync_queue_history(_pool(request), since)
    return {"data": [dict(row) for row in rows], "hours": hours, "from": since.isoformat()}


@router.get("/nodes/sync")
async def node_sync_status(request: Request) -> dict:
    rows = await fetch_latest_sync(_pool(request))
    return {"data": [dict(row) for row in rows], "count": len(rows)}


@router.get("/nodes/sync/history")
async def node_sync_history(
    request: Request,
    hours: int = Query(default=24, ge=1, le=336),
) -> dict:
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    rows = await fetch_sync_history(_pool(request), since)
    return {"data": [dict(row) for row in rows], "hours": hours, "from": since.isoformat()}


@router.get("/alerts")
async def list_alerts(
    request: Request,
    active_only: bool = True,
    limit: int = Query(default=100, ge=1, le=500),
) -> dict:
    rows = await fetch_alerts(_pool(request), active_only=active_only, limit=limit)
    return {"data": [dict(row) for row in rows], "count": len(rows)}


@router.patch("/alerts/{alert_id}")
async def update_alert(alert_id: UUID, update: AlertUpdate, request: Request) -> dict:
    result = await _pool(request).fetchrow(
        """
        UPDATE telemetry_alerts
        SET acknowledged_at = CASE
              WHEN $2::boolean IS NULL THEN acknowledged_at
              WHEN $2 THEN COALESCE(acknowledged_at, now()) ELSE NULL END,
            resolved_at = CASE
              WHEN $3::boolean IS NULL THEN resolved_at
              WHEN $3 THEN COALESCE(resolved_at, now()) ELSE NULL END,
            updated_at = now()
        WHERE alert_id = $1
        RETURNING alert_id, severity, source, title, details,
          (acknowledged_at IS NOT NULL) AS acknowledged,
          (resolved_at IS NOT NULL) AS resolved, occurred_at, acknowledged_at, resolved_at
        """,
        alert_id,
        update.acknowledged,
        update.resolved,
    )
    if result is None:
        raise HTTPException(status_code=404, detail="Alert not found")
    data = dict(result)
    hub = getattr(request.app.state, "hub", None)
    if hub is not None:
        await hub.broadcast({"type": "alert_updated", "data": jsonable_encoder(data)})
    return {"data": data}


@router.post("/ingest/batch", status_code=status.HTTP_202_ACCEPTED)
async def ingest_batch(batch: TelemetryBatch, request: Request) -> dict:
    ingestor = getattr(request.app.state, "ingestor", None)
    if ingestor is None:
        raise HTTPException(status_code=503, detail="Telemetry ingest worker is not ready")
    try:
        counts = await ingestor.enqueue(batch)
    except IngestQueueFull as exc:
        raise HTTPException(status_code=503, detail=str(exc), headers={"Retry-After": "1"}) from exc
    return {"accepted": sum(counts.values()), "by_type": counts, "queue": ingestor.queue.qsize()}


@router.get("/ingest/status")
async def ingest_status(request: Request) -> dict:
    ingestor = getattr(request.app.state, "ingestor", None)
    if ingestor is None:
        raise HTTPException(status_code=503, detail="Telemetry ingest worker is not ready")
    health = ingestor.health()
    # Do not return database error text in an API response.
    if health["last_error"]:
        health["last_error"] = "Database write retry in progress"
    return health
