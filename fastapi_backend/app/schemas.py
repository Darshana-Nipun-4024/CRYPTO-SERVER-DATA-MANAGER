from __future__ import annotations

from datetime import datetime, timezone
from enum import StrEnum
from typing import Annotated
from uuid import UUID, uuid4

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from .settings import settings


def require_aware_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("timestamps must include a timezone")
    return value.astimezone(timezone.utc)


UtcDateTime = Annotated[datetime, AfterValidator(require_aware_utc)]


class Direction(StrEnum):
    INGEST = "ingest"
    EGRESS = "egress"


class SyncState(StrEnum):
    SYNCING = "syncing"
    SYNCED = "synced"
    STALLED = "stalled"
    OFFLINE = "offline"
    ERROR = "error"


class Severity(StrEnum):
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


class StorageSample(BaseModel):
    model_config = ConfigDict(extra="forbid")

    drive_id: UUID
    drive_name: Annotated[str, Field(min_length=1, max_length=120)]
    mount_path: Annotated[str, Field(min_length=1, max_length=512)]
    capacity_bytes: Annotated[int, Field(gt=0)]
    used_bytes: Annotated[int, Field(ge=0)]
    read_bytes_per_second: Annotated[float, Field(ge=0)] = 0
    write_bytes_per_second: Annotated[float, Field(ge=0)] = 0
    sampled_at: UtcDateTime = Field(default_factory=lambda: datetime.now(timezone.utc))

    @model_validator(mode="after")
    def validate_capacity(self) -> "StorageSample":
        if self.used_bytes > self.capacity_bytes:
            raise ValueError("used_bytes cannot exceed capacity_bytes")
        return self


class StreamSample(BaseModel):
    model_config = ConfigDict(extra="forbid")

    direction: Direction
    coin: Annotated[str, Field(min_length=1, max_length=16)] = "UNKNOWN"
    bytes_per_second: Annotated[float, Field(ge=0)]
    bytes_count: Annotated[int, Field(ge=0)] = 0
    recorded_at: UtcDateTime = Field(default_factory=lambda: datetime.now(timezone.utc))


class SystemSample(BaseModel):
    model_config = ConfigDict(extra="forbid")

    host_id: Annotated[str, Field(min_length=1, max_length=128)]
    cpu_percent: Annotated[float, Field(ge=0, le=100)]
    memory_total_bytes: Annotated[int, Field(gt=0)]
    memory_used_bytes: Annotated[int, Field(ge=0)]
    load_1m: Annotated[float, Field(ge=0)] = 0
    sampled_at: UtcDateTime = Field(default_factory=lambda: datetime.now(timezone.utc))

    @model_validator(mode="after")
    def validate_memory(self) -> "SystemSample":
        if self.memory_used_bytes > self.memory_total_bytes:
            raise ValueError("memory_used_bytes cannot exceed memory_total_bytes")
        return self


class SyncQueueSample(BaseModel):
    model_config = ConfigDict(extra="forbid")

    queue_name: Annotated[str, Field(min_length=1, max_length=128)]
    queued_count: Annotated[int, Field(ge=0)]
    active_count: Annotated[int, Field(ge=0)]
    failed_count: Annotated[int, Field(ge=0)] = 0
    oldest_wait_seconds: Annotated[float, Field(ge=0)] = 0
    sampled_at: UtcDateTime = Field(default_factory=lambda: datetime.now(timezone.utc))


class NodeSyncSample(BaseModel):
    model_config = ConfigDict(extra="forbid")

    node_id: Annotated[str, Field(min_length=1, max_length=128)]
    chain: Annotated[str, Field(min_length=1, max_length=64)]
    status: SyncState
    current_height: Annotated[int, Field(ge=0)] = 0
    target_height: Annotated[int, Field(ge=0)] = 0
    peer_count: Annotated[int, Field(ge=0)] = 0
    sync_lag_seconds: Annotated[float, Field(ge=0)] = 0
    observed_at: UtcDateTime = Field(default_factory=lambda: datetime.now(timezone.utc))


class AlertSample(BaseModel):
    model_config = ConfigDict(extra="forbid")

    alert_id: UUID = Field(default_factory=uuid4)
    severity: Severity
    source: Annotated[str, Field(min_length=1, max_length=128)]
    title: Annotated[str, Field(min_length=1, max_length=300)]
    details: Annotated[str, Field(max_length=8000)] = ""
    acknowledged: bool = False
    resolved: bool = False
    occurred_at: UtcDateTime = Field(default_factory=lambda: datetime.now(timezone.utc))


class TelemetryBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    storage: list[StorageSample] = Field(default_factory=list, max_length=settings.max_request_items)
    streams: list[StreamSample] = Field(default_factory=list, max_length=settings.max_request_items)
    node_sync: list[NodeSyncSample] = Field(default_factory=list, max_length=settings.max_request_items)
    system: list[SystemSample] = Field(default_factory=list, max_length=settings.max_request_items)
    sync_queue: list[SyncQueueSample] = Field(default_factory=list, max_length=settings.max_request_items)
    alerts: list[AlertSample] = Field(default_factory=list, max_length=settings.max_request_items)

    @model_validator(mode="after")
    def validate_total_items(self) -> "TelemetryBatch":
        total = (
            len(self.storage) + len(self.streams) + len(self.node_sync)
            + len(self.system) + len(self.sync_queue) + len(self.alerts)
        )
        if total == 0:
            raise ValueError("at least one telemetry sample is required")
        if total > settings.max_request_items:
            raise ValueError(f"batch contains {total} records; limit is {settings.max_request_items}")
        return self

    def record_count(self) -> int:
        return (
            len(self.storage) + len(self.streams) + len(self.node_sync)
            + len(self.system) + len(self.sync_queue) + len(self.alerts)
        )

    def as_event(self) -> dict:
        return self.model_dump(mode="json")


class AlertUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    acknowledged: bool | None = None
    resolved: bool | None = None

    @model_validator(mode="after")
    def require_update(self) -> "AlertUpdate":
        if self.acknowledged is None and self.resolved is None:
            raise ValueError("provide acknowledged and/or resolved")
        return self
