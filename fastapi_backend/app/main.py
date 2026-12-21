from __future__ import annotations

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import AsyncIterator

import asyncpg
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .hub import TelemetryHub
from .ingest import BatchIngestor
from .middleware import RequestBodyLimitMiddleware
from .control_routes import agent_router, router as control_router
from .repository import fetch_overview
from .runtime_config import RuntimeConfig, RuntimeConfigStore
from .routes import router
from .security import origin_is_allowed, token_is_valid
from .settings import settings

logging.basicConfig(level=getattr(logging, os.getenv("LOG_LEVEL", "INFO").upper(), logging.INFO))
logger = logging.getLogger(__name__)
SCHEMA_PATH = Path(__file__).resolve().parents[1] / "sql" / "schema.sql"
MAX_BODY_BYTES = 16 * 1024 * 1024


async def publish_event(app: FastAPI, event: dict) -> None:
    await app.state.hub.broadcast(event)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    config_store = RuntimeConfigStore()
    config_store.validate_key()
    runtime_config = config_store.load(RuntimeConfig.from_environment())
    if not runtime_config.database_url:
        raise RuntimeError("TIMESCALEDB_URL is required; configure it in Settings or the service environment")
    if settings.environment == "production" and len(runtime_config.api_token) < 32:
        raise RuntimeError("Set a random API token of at least 32 characters in production")
    pool = await asyncpg.create_pool(
        dsn=runtime_config.database_url,
        min_size=runtime_config.pool_min_size,
        max_size=runtime_config.pool_max_size,
        command_timeout=settings.pool_command_timeout,
        statement_cache_size=settings.statement_cache_size,
        server_settings={"application_name": "csdm-fastapi-telemetry"},
    )
    app.state.pool = pool
    app.state.runtime_config = runtime_config
    app.state.config_store = config_store
    try:
        if settings.auto_migrate:
            logger.warning("AUTO_MIGRATE is enabled; applying TimescaleDB schema at startup")
            await pool.execute(SCHEMA_PATH.read_text(encoding="utf-8"))
        extension_version = await pool.fetchval(
            "SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'"
        )
        if extension_version is None:
            raise RuntimeError("TimescaleDB extension is missing; apply fastapi_backend/sql/schema.sql")
        schema_present = await pool.fetchval(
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
        if not schema_present:
            raise RuntimeError("Telemetry tables or continuous aggregates are missing; apply fastapi_backend/sql/schema.sql")

        app.state.hub = TelemetryHub()
        app.state.ingestor = BatchIngestor(pool, lambda event: publish_event(app, event))
        app.state.ingestor.start()
        logger.info(
            "FastAPI telemetry API ready (TimescaleDB %s, pool %s-%s)",
            extension_version,
            runtime_config.pool_min_size,
            runtime_config.pool_max_size,
        )
        yield
    finally:
        hub = getattr(app.state, "hub", None)
        if hub is not None:
            await hub.close_all()
        ingestor = getattr(app.state, "ingestor", None)
        if ingestor is not None:
            await ingestor.stop()
        await pool.close()


app = FastAPI(
    title="Crypto Server Data Manager Telemetry API",
    version="1.0.0",
    description="High-throughput telemetry ingestion and TimescaleDB query API.",
    lifespan=lifespan,
)

if settings.allowed_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Control-Agent-Token"],
        max_age=600,
    )


app.add_middleware(RequestBodyLimitMiddleware, max_body_bytes=MAX_BODY_BYTES)


@app.get("/health/live", tags=["health"])
async def liveness() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready", tags=["health"])
async def readiness(request: Request):
    pool = getattr(request.app.state, "pool", None)
    if pool is None:
        return JSONResponse(status_code=503, content={"status": "not_ready", "database": False})
    try:
        async with pool.acquire() as connection:
            version = await connection.fetchval(
                "SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'"
            )
        if not version:
            return JSONResponse(status_code=503, content={"status": "degraded", "database": True, "timescaledb": False})
        return {"status": "ok", "database": True, "timescaledb": True, "timescaledb_version": version}
    except Exception:
        logger.exception("Readiness probe failed")
        return JSONResponse(status_code=503, content={"status": "degraded", "database": False})


app.include_router(router)
app.include_router(control_router)
app.include_router(agent_router)


@app.websocket("/api/v1/ws/telemetry")
async def telemetry_websocket(websocket: WebSocket) -> None:
    host = websocket.headers.get("host")
    origin = websocket.headers.get("origin")
    if not origin_is_allowed(origin, host):
        await websocket.close(code=1008, reason="Origin is not allowed")
        return

    await websocket.accept()
    runtime_config = getattr(websocket.app.state, "runtime_config", RuntimeConfig.from_environment())
    if runtime_config.api_token:
        try:
            message = await asyncio.wait_for(websocket.receive_json(), timeout=5)
        except (TimeoutError, WebSocketDisconnect, json.JSONDecodeError):
            await websocket.close(code=4401, reason="Authentication required")
            return
        if not isinstance(message, dict) or message.get("type") != "auth" or not token_is_valid(message.get("token"), runtime_config.api_token):
            await websocket.close(code=4401, reason="Invalid credentials")
            return

    pool = getattr(websocket.app.state, "pool", None)
    hub = getattr(websocket.app.state, "hub", None)
    if pool is None or hub is None:
        await websocket.close(code=1013, reason="Telemetry service is not ready")
        return
    try:
        initial = [
            {"type": "ready", "data": {"timestamp": datetime.now(timezone.utc).isoformat()}},
            {"type": "snapshot", "data": await fetch_overview(pool)},
        ]
        await hub.connect(websocket, initial, accepted=True)
        while True:
            message = await websocket.receive_text()
            if message == "ping":
                await hub.send_to(websocket, {"type": "pong", "data": {"timestamp": datetime.now(timezone.utc).isoformat()}})
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("Telemetry WebSocket failed")
    finally:
        await hub.disconnect(websocket)
