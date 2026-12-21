from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ControlCommandType(StrEnum):
    SYNC_PAUSE = "sync.pause"
    SYNC_RESUME = "sync.resume"
    SYNC_RETRY = "sync.retry"
    NODE_DRAIN = "node.drain"
    CLUSTER_SCRUB = "cluster.scrub"
    CLUSTER_REBALANCE = "cluster.rebalance"
    BACKUP_START = "backup.start"
    RUNBOOK_EXECUTE = "runbook.execute"


class CommandStatus(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class CommandCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command_type: ControlCommandType
    target_agent: Annotated[str, Field(min_length=1, max_length=128)]
    target_id: Annotated[str | None, Field(max_length=128)] = None
    args: dict[str, object] = Field(default_factory=dict, max_length=32)
    idempotency_key: Annotated[str, Field(min_length=8, max_length=128)]

    @model_validator(mode="after")
    def validate_target(self) -> "CommandCreate":
        required_target = self.command_type in {
            ControlCommandType.SYNC_PAUSE,
            ControlCommandType.SYNC_RESUME,
            ControlCommandType.SYNC_RETRY,
            ControlCommandType.NODE_DRAIN,
            ControlCommandType.CLUSTER_SCRUB,
            ControlCommandType.CLUSTER_REBALANCE,
            ControlCommandType.BACKUP_START,
            ControlCommandType.RUNBOOK_EXECUTE,
        }
        if required_target and not self.target_id:
            raise ValueError("target_id is required for this command")
        if len(str(self.args).encode()) > 8192:
            raise ValueError("command arguments must be 8 KB or smaller")
        return self


LiteralStatus = Literal["succeeded", "failed"]


class CommandResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: LiteralStatus
    result: dict[str, object] = Field(default_factory=dict, max_length=64)
    detail: Annotated[str, Field(max_length=2000)] = ""


class ClusterUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, Field(min_length=1, max_length=120)]
    cluster_type: Annotated[str, Field(min_length=1, max_length=64)] = "filesystem"
    health: Annotated[str, Field(min_length=1, max_length=32)] = "unknown"
    mount_path: Annotated[str, Field(min_length=1, max_length=512)]
    drive_ids: list[UUID] = Field(default_factory=list, max_length=256)


class RunbookStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    command_type: ControlCommandType
    target_id: Annotated[str, Field(min_length=1, max_length=128)]
    args: dict[str, object] = Field(default_factory=dict, max_length=32)
    continue_on_error: bool = False

    @model_validator(mode="after")
    def prevent_recursive_runbooks(self) -> "RunbookStep":
        if self.command_type == ControlCommandType.RUNBOOK_EXECUTE:
            raise ValueError("runbooks cannot recursively invoke other runbooks")
        return self


class RunbookUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, Field(min_length=1, max_length=120)]
    description: Annotated[str, Field(max_length=1000)] = ""
    enabled: bool = True
    steps: list[RunbookStep] = Field(min_length=1, max_length=20)


class QueryDataset(StrEnum):
    STORAGE = "storage"
    STREAMS = "streams"
    NODES = "nodes"
    SYSTEM = "system"
    QUEUES = "queues"
    ALERTS = "alerts"
    BACKUPS = "backups"


class QueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dataset: QueryDataset
    hours: int = Field(default=24, ge=1, le=8760)
    limit: int = Field(default=100, ge=1, le=1000)
