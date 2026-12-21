from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.encoders import jsonable_encoder

from .control_schemas import (
    ClusterUpdate,
    CommandCreate,
    CommandResult,
    CommandStatus,
    ControlCommandType,
    QueryDataset,
    QueryRequest,
    RunbookUpdate,
)
from .repository import (
    fetch_alerts,
    fetch_latest_sync,
    fetch_overview,
    fetch_storage_drives,
    fetch_streams,
    fetch_system_current,
    fetch_sync_queue_current,
)
from .security import require_api_token, require_control_agent_token

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["dashboard-control"], dependencies=[Depends(require_api_token)])
agent_router = APIRouter(
    prefix="/api/v1/agents",
    tags=["control-agent"],
    dependencies=[Depends(require_control_agent_token)],
)
MAX_COMMANDS_IN_FLIGHT = 10_000


def _pool(request: Request) -> asyncpg.Pool:
    pool = getattr(request.app.state, "pool", None)
    if pool is None:
        raise HTTPException(status_code=503, detail="Telemetry database is not ready")
    return pool


def _decode_json(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value
    return value


def _row(row) -> dict:
    result = dict(row)
    for key in ("args", "result", "metadata", "steps", "details", "drives"):
        if key in result:
            result[key] = _decode_json(result[key])
    return result


async def _publish(request: Request, message: dict) -> None:
    hub = getattr(request.app.state, "hub", None)
    if hub is not None:
        await hub.broadcast(jsonable_encoder(message))


async def _enqueue_command(
    connection: asyncpg.Connection,
    *,
    command_id: UUID,
    command_type: str,
    target_agent: str,
    target_id: str | None,
    args: dict,
    idempotency_key: str,
) -> asyncpg.Record:
    existing = await connection.fetchrow(
        "SELECT * FROM dashboard_commands WHERE idempotency_key = $1", idempotency_key
    )
    if existing is not None:
        if (
            existing["command_type"] != command_type
            or existing["target_agent"] != target_agent
            or existing["target_id"] != target_id
            or _decode_json(existing["args"]) != args
        ):
            raise HTTPException(status_code=409, detail="Idempotency key was already used for a different command")
        return existing
    active_count = await connection.fetchval(
        "SELECT count(*) FROM dashboard_commands WHERE status IN ('pending','running')"
    )
    if active_count >= MAX_COMMANDS_IN_FLIGHT:
        raise HTTPException(status_code=429, detail="Control queue is at capacity; retry later", headers={"Retry-After": "2"})
    row = await connection.fetchrow(
        """
        INSERT INTO dashboard_commands
          (command_id, command_type, target_agent, target_id, args, idempotency_key)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING *
        """,
        command_id, command_type, target_agent, target_id,
        json.dumps(args, separators=(",", ":")), idempotency_key,
    )
    if row is not None:
        return row
    existing = await connection.fetchrow(
        "SELECT * FROM dashboard_commands WHERE idempotency_key = $1", idempotency_key
    )
    if existing is None:
        raise HTTPException(status_code=503, detail="Could not enqueue command")
    if (
        existing["command_type"] != command_type
        or existing["target_agent"] != target_agent
        or existing["target_id"] != target_id
        or _decode_json(existing["args"]) != args
    ):
        raise HTTPException(status_code=409, detail="Idempotency key was already used for a different command")
    return existing


@router.get("/dashboard/overview")
async def dashboard_overview(request: Request) -> dict:
    pool = _pool(request)
    overview, system, queues, drives = await asyncio.gather(
        fetch_overview(pool), fetch_system_current(pool), fetch_sync_queue_current(pool), fetch_storage_drives(pool)
    )
    return {"overview": overview, "system": [dict(row) for row in system], "sync_queue": [dict(row) for row in queues], "drives": [dict(row) for row in drives]}


@router.get("/analytics/summary")
async def analytics_summary(request: Request) -> dict:
    pool = _pool(request)
    overview, streams, nodes = await asyncio.gather(
        fetch_overview(pool), fetch_streams(pool), fetch_latest_sync(pool)
    )
    return {
        "overview": overview,
        "streams_by_coin": [dict(row) for row in streams],
        "node_health": {
            "nodes": len(nodes),
            "unhealthy": sum(row["status"] in {"stalled", "offline", "error"} for row in nodes),
        },
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/nodes")
async def list_nodes(request: Request) -> dict:
    rows = await fetch_latest_sync(_pool(request))
    return {"data": [dict(row) for row in rows], "count": len(rows)}


@router.get("/clusters")
async def list_clusters(request: Request) -> dict:
    rows = await _pool(request).fetch(
        """
        SELECT c.cluster_id, c.name, c.cluster_type, c.health, c.mount_path, c.metadata,
               c.created_at, c.updated_at,
               COALESCE(jsonb_agg(jsonb_build_object(
                 'drive_id', d.drive_id, 'name', d.name, 'mount_path', d.mount_path,
                 'capacity_bytes', latest.capacity_bytes, 'used_bytes', latest.used_bytes,
                 'recorded_at', latest.recorded_at
               )) FILTER (WHERE d.drive_id IS NOT NULL), '[]'::jsonb) AS drives
        FROM storage_clusters c
        LEFT JOIN storage_cluster_drives cd ON cd.cluster_id = c.cluster_id
        LEFT JOIN storage_drives d ON d.drive_id = cd.drive_id
        LEFT JOIN LATERAL (
          SELECT capacity_bytes, used_bytes, recorded_at FROM storage_telemetry t
          WHERE t.drive_id = d.drive_id ORDER BY recorded_at DESC LIMIT 1
        ) latest ON true
        GROUP BY c.cluster_id ORDER BY c.name
        """
    )
    return {"data": [_row(row) for row in rows], "count": len(rows)}


@router.get("/clusters/{cluster_id}")
async def get_cluster(cluster_id: UUID, request: Request) -> dict:
    result = await list_clusters(request)
    cluster = next((item for item in result["data"] if item["cluster_id"] == cluster_id), None)
    if cluster is None:
        raise HTTPException(status_code=404, detail="Storage cluster not found")
    return {"data": cluster}


@router.put("/clusters/{cluster_id}")
async def upsert_cluster(cluster_id: UUID, update: ClusterUpdate, request: Request) -> dict:
    pool = _pool(request)
    async with pool.acquire() as connection:
        async with connection.transaction():
            distinct_drive_ids = list(dict.fromkeys(update.drive_ids))
            found = await connection.fetchval(
                "SELECT count(*) FROM storage_drives WHERE drive_id = ANY($1::uuid[])", distinct_drive_ids
            )
            if found != len(distinct_drive_ids):
                raise HTTPException(status_code=422, detail="One or more drive IDs are unknown")
            row = await connection.fetchrow(
                """
                INSERT INTO storage_clusters (cluster_id, name, cluster_type, health, mount_path)
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (cluster_id) DO UPDATE SET name = EXCLUDED.name,
                  cluster_type = EXCLUDED.cluster_type, health = EXCLUDED.health,
                  mount_path = EXCLUDED.mount_path, updated_at = now()
                RETURNING cluster_id, name, cluster_type, health, mount_path, updated_at
                """,
                cluster_id, update.name, update.cluster_type, update.health, update.mount_path,
            )
            await connection.execute("DELETE FROM storage_cluster_drives WHERE cluster_id = $1", cluster_id)
            if distinct_drive_ids:
                await connection.executemany(
                    "INSERT INTO storage_cluster_drives (cluster_id, drive_id) VALUES ($1, $2)",
                    [(cluster_id, drive_id) for drive_id in distinct_drive_ids],
                )
    await _publish(request, {"type": "cluster_updated", "data": dict(row)})
    return {"data": dict(row)}


@router.get("/topology")
async def get_topology(request: Request) -> dict:
    pool = _pool(request)
    nodes, clusters, links, streams = await asyncio.gather(
        fetch_latest_sync(pool), list_clusters(request),
        pool.fetch("SELECT link_id, source_id, target_id, link_type, status, metadata, updated_at FROM network_topology_links ORDER BY source_id, target_id"),
        fetch_streams(pool),
    )
    return {
        "nodes": [dict(row) for row in nodes], "clusters": clusters["data"],
        "links": [_row(row) for row in links], "streams": [dict(row) for row in streams],
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


@router.put("/topology/links/{link_id}")
async def upsert_topology_link(
    link_id: UUID,
    request: Request,
    source_id: str = Query(min_length=1, max_length=128),
    target_id: str = Query(min_length=1, max_length=128),
    link_type: str = Query(min_length=1, max_length=64),
    link_status: str = Query(default="unknown", min_length=1, max_length=32),
) -> dict:
    row = await _pool(request).fetchrow(
        """
        INSERT INTO network_topology_links (link_id, source_id, target_id, link_type, status)
        VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (source_id, target_id, link_type) DO UPDATE SET status=EXCLUDED.status, updated_at=now()
        RETURNING link_id, source_id, target_id, link_type, status, updated_at
        """,
        link_id, source_id, target_id, link_type, link_status,
    )
    await _publish(request, {"type": "topology_link_updated", "data": dict(row)})
    return {"data": dict(row)}


@router.get("/runbooks")
async def list_runbooks(request: Request) -> dict:
    rows = await _pool(request).fetch(
        "SELECT runbook_id, name, description, enabled, steps, created_at, updated_at FROM operational_runbooks ORDER BY name"
    )
    return {"data": [_row(row) for row in rows], "count": len(rows)}


@router.put("/runbooks/{runbook_id}")
async def save_runbook(runbook_id: UUID, update: RunbookUpdate, request: Request) -> dict:
    try:
        row = await _pool(request).fetchrow(
            """
            INSERT INTO operational_runbooks (runbook_id, name, description, enabled, steps)
            VALUES ($1,$2,$3,$4,$5::jsonb)
            ON CONFLICT (runbook_id) DO UPDATE SET name=EXCLUDED.name,
              description=EXCLUDED.description, enabled=EXCLUDED.enabled,
              steps=EXCLUDED.steps, updated_at=now()
            RETURNING runbook_id, name, description, enabled, steps, created_at, updated_at
            """,
            runbook_id, update.name, update.description, update.enabled,
            json.dumps([step.model_dump(mode="json") for step in update.steps]),
        )
    except asyncpg.UniqueViolationError as exc:
        raise HTTPException(status_code=409, detail="A runbook with that name already exists") from exc
    await _publish(request, {"type": "runbook_updated", "data": _row(row)})
    return {"data": _row(row)}


@router.delete("/runbooks/{runbook_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_runbook(runbook_id: UUID, request: Request) -> None:
    pool = _pool(request)
    active = await pool.fetchval(
        """
        SELECT EXISTS(SELECT 1 FROM dashboard_commands
          WHERE command_type='runbook.execute' AND target_id=$1 AND status IN ('pending','running'))
        """,
        str(runbook_id),
    )
    if active:
        raise HTTPException(status_code=409, detail="Runbook has pending or running executions")
    result = await pool.execute("DELETE FROM operational_runbooks WHERE runbook_id=$1", runbook_id)
    if int(result.rsplit(" ", 1)[-1]) == 0:
        raise HTTPException(status_code=404, detail="Runbook not found")
    await _publish(request, {"type": "runbook_deleted", "data": {"runbook_id": str(runbook_id)}})


@router.post("/runbooks/{runbook_id}/execute", status_code=status.HTTP_202_ACCEPTED)
async def execute_runbook(
    runbook_id: UUID,
    request: Request,
    idempotency_key: str = Query(min_length=8, max_length=128),
    target_agent: str = Query(min_length=1, max_length=128),
) -> dict:
    async with _pool(request).acquire() as connection:
        async with connection.transaction():
            runbook = await connection.fetchrow(
                "SELECT runbook_id, enabled FROM operational_runbooks WHERE runbook_id=$1", runbook_id
            )
            if runbook is None:
                raise HTTPException(status_code=404, detail="Runbook not found")
            if not runbook["enabled"]:
                raise HTTPException(status_code=409, detail="Runbook is disabled")
            row = await _enqueue_command(
                connection, command_id=uuid4(), command_type=ControlCommandType.RUNBOOK_EXECUTE.value,
                target_agent=target_agent, target_id=str(runbook_id), args={"runbook_id": str(runbook_id)},
                idempotency_key=idempotency_key,
            )
    await _publish(request, {"type": "command_queued", "data": _row(row)})
    return {"data": _row(row)}


@router.get("/backups")
async def list_backups(request: Request, limit: int = Query(default=100, ge=1, le=500)) -> dict:
    rows = await _pool(request).fetch(
        "SELECT backup_id, command_id, target_id, backup_type, status, bytes_total, details, started_at, finished_at FROM backup_runs ORDER BY started_at DESC LIMIT $1",
        limit,
    )
    return {"data": [_row(row) for row in rows], "count": len(rows)}


@router.post("/backups", status_code=status.HTTP_202_ACCEPTED)
async def start_backup(
    request: Request,
    target_id: str = Query(min_length=1, max_length=128),
    backup_type: str = Query(default="snapshot", pattern="^(full|incremental|snapshot)$"),
    idempotency_key: str = Query(min_length=8, max_length=128),
    target_agent: str = Query(min_length=1, max_length=128),
) -> dict:
    backup_id = uuid5(NAMESPACE_URL, f"csdm-backup:{idempotency_key}")
    async with _pool(request).acquire() as connection:
        async with connection.transaction():
            command = await _enqueue_command(
                connection, command_id=uuid4(), command_type=ControlCommandType.BACKUP_START.value,
                target_agent=target_agent, target_id=target_id,
                args={"backup_id": str(backup_id), "backup_type": backup_type}, idempotency_key=idempotency_key,
            )
            row = await connection.fetchrow(
                """
                INSERT INTO backup_runs (backup_id, command_id, target_id, backup_type, status)
                VALUES ($1,$2,$3,$4,'queued')
                ON CONFLICT (command_id) DO UPDATE SET command_id=EXCLUDED.command_id
                RETURNING backup_id, command_id, target_id, backup_type, status, started_at
                """,
                backup_id, command["command_id"], target_id, backup_type,
            )
    await _publish(request, {"type": "backup_queued", "data": dict(row)})
    return {"data": dict(row), "command": _row(command)}


@router.post("/commands", status_code=status.HTTP_202_ACCEPTED)
async def create_command(command: CommandCreate, request: Request) -> dict:
    async with _pool(request).acquire() as connection:
        async with connection.transaction():
            row = await _enqueue_command(
                connection, command_id=uuid4(), command_type=command.command_type.value,
                target_agent=command.target_agent, target_id=command.target_id,
                args=command.args, idempotency_key=command.idempotency_key,
            )
    await _publish(request, {"type": "command_queued", "data": _row(row)})
    return {"data": _row(row)}


@router.get("/commands")
async def list_commands(
    request: Request,
    command_status: CommandStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict:
    rows = await _pool(request).fetch(
        "SELECT * FROM dashboard_commands WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT $2",
        command_status.value if command_status else None, limit,
    )
    return {"data": [_row(row) for row in rows], "count": len(rows)}


@agent_router.post("/commands/poll")
async def poll_commands(
    request: Request,
    agent_id: str = Query(min_length=1, max_length=128),
    limit: int = Query(default=8, ge=1, le=32),
    lease_seconds: int = Query(default=60, ge=10, le=300),
) -> dict:
    async with _pool(request).acquire() as connection:
        async with connection.transaction():
            rows = await connection.fetch(
                """
                WITH available AS (
                  SELECT command_id FROM dashboard_commands
                  WHERE (status='pending' OR (status='running' AND lease_expires_at < now()))
                    AND target_agent=$1
                  ORDER BY created_at, command_id
                  LIMIT $2 FOR UPDATE SKIP LOCKED
                )
                UPDATE dashboard_commands c
                SET status='running', claimed_by=$1,
                    lease_expires_at=now()+($3::int * interval '1 second'),
                    attempts=attempts+1, updated_at=now()
                FROM available a WHERE c.command_id=a.command_id
                RETURNING c.*
                """,
                agent_id, limit, lease_seconds,
            )
            backup_ids = [row["command_id"] for row in rows if row["command_type"] == ControlCommandType.BACKUP_START.value]
            if backup_ids:
                await connection.execute(
                    "UPDATE backup_runs SET status='running', started_at=now() WHERE command_id = ANY($1::uuid[]) AND status='queued'",
                    backup_ids,
                )
    return {"data": [_row(row) for row in rows], "count": len(rows)}


@agent_router.post("/commands/{command_id}/result")
async def report_command_result(
    command_id: UUID,
    result: CommandResult,
    request: Request,
    agent_id: str = Query(min_length=1, max_length=128),
) -> dict:
    async with _pool(request).acquire() as connection:
        async with connection.transaction():
            row = await connection.fetchrow(
                """
                UPDATE dashboard_commands SET status=$3, result=$4::jsonb, detail=$5,
                  lease_expires_at=NULL, updated_at=now()
                WHERE command_id=$1 AND claimed_by=$2 AND status='running' AND lease_expires_at >= now()
                RETURNING *
                """,
                command_id, agent_id, result.status, json.dumps(result.result), result.detail,
            )
            if row is None:
                raise HTTPException(status_code=409, detail="Command is not leased to this agent")
            if row["command_type"] == ControlCommandType.BACKUP_START.value:
                value = result.result.get("bytes_total", 0)
                bytes_total = int(value) if str(value).isdigit() else 0
                await connection.execute(
                    """
                    UPDATE backup_runs SET status=$2, bytes_total=$3, details=$4::jsonb,
                      finished_at=now() WHERE command_id=$1
                    """,
                    command_id, "completed" if result.status == "succeeded" else "failed",
                    bytes_total, json.dumps(result.result),
                )
    await _publish(request, {"type": "command_updated", "data": _row(row)})
    return {"data": _row(row)}


@router.post("/commands/{command_id}/cancel")
async def cancel_command(command_id: UUID, request: Request) -> dict:
    row = await _pool(request).fetchrow(
        "UPDATE dashboard_commands SET status='cancelled', updated_at=now() WHERE command_id=$1 AND status='pending' RETURNING *",
        command_id,
    )
    if row is None:
        raise HTTPException(status_code=409, detail="Only pending commands can be cancelled")
    if row["command_type"] == ControlCommandType.BACKUP_START.value:
        await _pool(request).execute(
            "UPDATE backup_runs SET status='cancelled', finished_at=now() WHERE command_id=$1", command_id
        )
    await _publish(request, {"type": "command_updated", "data": _row(row)})
    return {"data": _row(row)}


@router.post("/commands/{command_id}/retry", status_code=status.HTTP_202_ACCEPTED)
async def retry_command(
    command_id: UUID,
    request: Request,
    idempotency_key: str = Query(min_length=8, max_length=128),
) -> dict:
    pool = _pool(request)
    duplicate = await pool.fetchval(
        "SELECT EXISTS(SELECT 1 FROM dashboard_commands WHERE idempotency_key=$1 AND command_id<>$2)",
        idempotency_key, command_id,
    )
    if duplicate:
        raise HTTPException(status_code=409, detail="Idempotency key already exists")
    row = await pool.fetchrow(
        """
        UPDATE dashboard_commands SET status='pending', idempotency_key=$2,
          claimed_by=NULL, lease_expires_at=NULL, detail='', updated_at=now()
        WHERE command_id=$1 AND status='failed' RETURNING *
        """,
        command_id, idempotency_key,
    )
    if row is None:
        raise HTTPException(status_code=409, detail="Only failed commands can be retried")
    if row["command_type"] == ControlCommandType.BACKUP_START.value:
        await pool.execute(
            "UPDATE backup_runs SET status='queued', finished_at=NULL WHERE command_id=$1", command_id
        )
    await _publish(request, {"type": "command_queued", "data": _row(row)})
    return {"data": _row(row)}


@router.post("/query/execute")
async def execute_dashboard_query(query: QueryRequest, request: Request) -> dict:
    """Run a bounded read-only query template; arbitrary SQL is intentionally not accepted."""
    time_column = {
        QueryDataset.STORAGE: "recorded_at", QueryDataset.STREAMS: "recorded_at",
        QueryDataset.NODES: "observed_at", QueryDataset.SYSTEM: "recorded_at",
        QueryDataset.QUEUES: "recorded_at", QueryDataset.ALERTS: "occurred_at",
        QueryDataset.BACKUPS: "started_at",
    }[query.dataset]
    table = {
        QueryDataset.STORAGE: "storage_telemetry", QueryDataset.STREAMS: "stream_telemetry",
        QueryDataset.NODES: "node_sync_telemetry", QueryDataset.SYSTEM: "system_telemetry",
        QueryDataset.QUEUES: "sync_queue_telemetry", QueryDataset.ALERTS: "telemetry_alerts",
        QueryDataset.BACKUPS: "backup_runs",
    }[query.dataset]
    rows = await _pool(request).fetch(
        f"SELECT * FROM {table} WHERE {time_column} >= now() - ($1::int * interval '1 hour') ORDER BY {time_column} DESC LIMIT $2",
        query.hours, query.limit,
    )
    return {"dataset": query.dataset.value, "data": [dict(row) for row in rows], "count": len(rows), "read_only": True}
