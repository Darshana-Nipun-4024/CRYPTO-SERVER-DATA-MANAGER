from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .runtime_config import validate_database_url


class RuntimeConfigUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    api_token: str | None = Field(default=None, min_length=24, max_length=512)
    timescaledb_url: str | None = Field(default=None, min_length=12, max_length=2048)
    pool_min_size: int | None = Field(default=None, ge=1, le=100)
    pool_max_size: int | None = Field(default=None, ge=1, le=500)

    @model_validator(mode="after")
    def validate_update(self) -> "RuntimeConfigUpdate":
        if all(getattr(self, key) is None for key in ("api_token", "timescaledb_url", "pool_min_size", "pool_max_size")):
            raise ValueError("provide at least one configuration value")
        if self.timescaledb_url is not None:
            validate_database_url(self.timescaledb_url)
        if self.pool_min_size is not None and self.pool_max_size is not None and self.pool_min_size > self.pool_max_size:
            raise ValueError("pool_min_size cannot exceed pool_max_size")
        return self
