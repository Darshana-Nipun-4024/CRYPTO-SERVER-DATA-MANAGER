from __future__ import annotations

import json
import os
from dataclasses import dataclass

from dotenv import load_dotenv

load_dotenv()


def _int_env(name: str, default: int, *, minimum: int, maximum: int) -> int:
    raw = os.getenv(name, str(default))
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


@dataclass(frozen=True, slots=True)
class Settings:
    database_url: str
    api_token: str
    control_agent_tokens: dict[str, str]
    allowed_origins: tuple[str, ...]
    environment: str
    pool_min_size: int
    pool_max_size: int
    pool_command_timeout: float
    statement_cache_size: int
    ingest_batch_size: int
    ingest_batch_wait_ms: int
    ingest_queue_size: int
    ingest_shutdown_timeout_seconds: int
    auto_migrate: bool
    max_request_items: int
    websocket_queue_size: int

    @classmethod
    def from_env(cls) -> "Settings":
        pool_min = _int_env("DB_POOL_MIN_SIZE", 2, minimum=1, maximum=100)
        pool_max = _int_env("DB_POOL_MAX_SIZE", 20, minimum=pool_min, maximum=500)
        try:
            control_agent_tokens = json.loads(os.getenv("CONTROL_AGENT_TOKENS", "{}"))
        except json.JSONDecodeError as exc:
            raise ValueError("CONTROL_AGENT_TOKENS must be a JSON object keyed by agent ID") from exc
        if not isinstance(control_agent_tokens, dict) or any(
            not isinstance(agent_id, str) or not agent_id or not isinstance(token, str) or len(token) < 24
            for agent_id, token in control_agent_tokens.items()
        ):
            raise ValueError("CONTROL_AGENT_TOKENS must map agent IDs to secrets of at least 24 characters")
        return cls(
            database_url=os.getenv("TIMESCALEDB_URL", "").strip(),
            api_token=os.getenv("TELEMETRY_API_TOKEN", ""),
            control_agent_tokens=control_agent_tokens,
            allowed_origins=tuple(
                origin.strip().rstrip("/")
                for origin in os.getenv("TELEMETRY_ALLOWED_ORIGINS", "").split(",")
                if origin.strip()
            ),
            environment=os.getenv("APP_ENV", "development").strip().lower(),
            pool_min_size=pool_min,
            pool_max_size=pool_max,
            pool_command_timeout=float(os.getenv("DB_COMMAND_TIMEOUT_SECONDS", "15")),
            statement_cache_size=_int_env("DB_STATEMENT_CACHE_SIZE", 100, minimum=0, maximum=10000),
            ingest_batch_size=_int_env("INGEST_BATCH_SIZE", 500, minimum=1, maximum=10000),
            ingest_batch_wait_ms=_int_env("INGEST_BATCH_WAIT_MS", 250, minimum=1, maximum=5000),
            ingest_queue_size=_int_env("INGEST_QUEUE_SIZE", 20000, minimum=100, maximum=1000000),
            ingest_shutdown_timeout_seconds=_int_env("INGEST_SHUTDOWN_TIMEOUT_SECONDS", 20, minimum=1, maximum=300),
            auto_migrate=os.getenv("AUTO_MIGRATE", "false").lower() in {"1", "true", "yes"},
            max_request_items=_int_env("MAX_INGEST_REQUEST_ITEMS", 5000, minimum=1, maximum=50000),
            websocket_queue_size=_int_env("WEBSOCKET_QUEUE_SIZE", 64, minimum=1, maximum=10000),
        )

    def validate_runtime(self) -> None:
        if not self.database_url:
            raise RuntimeError("TIMESCALEDB_URL is required to start the telemetry API")
        if self.environment == "production" and len(self.api_token) < 32:
            raise RuntimeError("Set TELEMETRY_API_TOKEN to a random secret of at least 32 characters in production")


settings = Settings.from_env()
