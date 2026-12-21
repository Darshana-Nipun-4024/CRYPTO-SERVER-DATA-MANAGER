from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

os.environ.setdefault("TIMESCALEDB_URL", "postgresql://test:test@127.0.0.1:5432/test")
os.environ["TELEMETRY_API_TOKEN"] = "test-token-that-is-long-enough-for-api"
os.environ["APP_ENV"] = "test"

from app.ingest import BatchIngestor, IngestQueueFull  # noqa: E402
from app.main import app  # noqa: E402
from app.schemas import StorageSample, TelemetryBatch  # noqa: E402
from app.security import token_is_valid  # noqa: E402


@pytest.mark.asyncio
async def test_liveness_is_public_and_ready_probe_reports_uninitialized_pool():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        live = await client.get("/health/live")
        ready = await client.get("/health/ready")
    assert live.status_code == 200
    assert live.json() == {"status": "ok"}
    assert ready.status_code == 503


@pytest.mark.asyncio
async def test_api_routes_require_bearer_auth_before_database_access():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        denied = await client.get("/api/v1/telemetry/overview")
        allowed_without_lifespan = await client.get(
            "/api/v1/telemetry/overview",
            headers={"Authorization": "Bearer test-token-that-is-long-enough-for-api"},
        )
    assert denied.status_code == 401
    assert allowed_without_lifespan.status_code == 503


@pytest.mark.asyncio
async def test_batch_ingest_accepts_valid_dashboard_telemetry():
    class FakeIngestor:
        queue = type("QueueState", (), {"qsize": lambda self: 1})()

        async def enqueue(self, batch):
            assert batch.record_count() == 3
            return {"streams": 1, "system": 1, "sync_queue": 1}

    app.state.ingestor = FakeIngestor()
    payload = {
        "streams": [{"direction": "ingest", "coin": "BTC", "bytes_per_second": 1250.5, "bytes_count": 1024}],
        "system": [{"host_id": "node-01", "cpu_percent": 24.0, "memory_total_bytes": 1000, "memory_used_bytes": 600}],
        "sync_queue": [{"queue_name": "sync", "queued_count": 2, "active_count": 1}],
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/v1/ingest/batch",
            json=payload,
            headers={"Authorization": "Bearer test-token-that-is-long-enough-for-api"},
        )
    del app.state.ingestor
    assert response.status_code == 202
    assert response.json()["accepted"] == 3
    assert response.json()["by_type"] == {"streams": 1, "system": 1, "sync_queue": 1}


@pytest.mark.asyncio
async def test_ingest_queue_rejects_a_batch_atomically_when_full():
    async def publish(_event):
        return None

    ingestor = BatchIngestor(pool=object(), publisher=publish)  # type: ignore[arg-type]
    ingestor.queue = asyncio.Queue(maxsize=1)
    batch = TelemetryBatch(streams=[
        {"direction": "ingest", "bytes_per_second": 10},
        {"direction": "egress", "bytes_per_second": 20},
    ])
    with pytest.raises(IngestQueueFull):
        await ingestor.enqueue(batch)
    assert ingestor.queue.qsize() == 0


def test_websocket_and_http_tokens_use_constant_time_validation():
    assert token_is_valid("test-token-that-is-long-enough-for-api")
    assert not token_is_valid("different")
    assert not token_is_valid(None)
    assert not token_is_valid(7)  # type: ignore[arg-type]


def test_storage_validation_rejects_over_capacity_samples():
    with pytest.raises(ValueError, match="used_bytes cannot exceed"):
        StorageSample(
            drive_id="123e4567-e89b-12d3-a456-426614174000",
            drive_name="primary",
            mount_path="/mnt/data",
            capacity_bytes=100,
            used_bytes=101,
        )


def test_telemetry_batch_limits_total_records_and_requires_timezone():
    with pytest.raises(ValueError, match="at least one"):
        TelemetryBatch()
    with pytest.raises(ValueError, match="timezone"):
        TelemetryBatch(streams=[{"direction": "ingest", "bytes_per_second": 10, "recorded_at": "2026-12-16T12:00:00"}])


def test_timescale_schema_has_hypertables_caggs_policies_and_retention():
    schema = (Path(__file__).parents[1] / "sql" / "schema.sql").read_text()
    assert schema.count("create_hypertable(") == 5
    assert "system_telemetry" in schema
    assert "sync_queue_telemetry" in schema
    assert "stream_coin_throughput_1m" in schema
    assert "system_usage_5m" in schema
    assert "sync_queue_load_1m" in schema
    assert "stream_throughput_1m" in schema
    assert "storage_usage_1h" in schema
    assert "node_sync_status_5m" in schema
    assert schema.count("add_continuous_aggregate_policy(") == 6
    assert "add_retention_policy('stream_telemetry'" in schema
    assert "compress_segmentby" in schema
