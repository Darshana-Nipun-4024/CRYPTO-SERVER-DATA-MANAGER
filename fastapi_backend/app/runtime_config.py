from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.parse import urlparse

from cryptography.fernet import Fernet, InvalidToken

from .settings import Settings, settings


@dataclass(frozen=True, slots=True)
class RuntimeConfig:
    database_url: str
    api_token: str
    pool_min_size: int
    pool_max_size: int

    @classmethod
    def from_environment(cls, source: Settings = settings) -> "RuntimeConfig":
        return cls(
            database_url=source.database_url,
            api_token=source.api_token,
            pool_min_size=source.pool_min_size,
            pool_max_size=source.pool_max_size,
        )

    def public_view(self) -> dict[str, object]:
        parsed = urlparse(self.database_url) if self.database_url else None
        return {
            "database_configured": bool(self.database_url),
            "database_host": parsed.hostname if parsed else None,
            "database_name": (parsed.path.lstrip("/") or None) if parsed else None,
            "api_token_configured": bool(self.api_token),
            "pool_min_size": self.pool_min_size,
            "pool_max_size": self.pool_max_size,
        }


class RuntimeConfigStore:
    """Persist mutable secrets in a Fernet-encrypted, owner-only config file."""

    def __init__(self, path: str | Path | None = None, key: str | None = None) -> None:
        self.path = Path(path or os.getenv("RUNTIME_CONFIG_FILE", "./data/runtime-config.enc"))
        self.key = key if key is not None else os.getenv("CONFIG_ENCRYPTION_KEY", "")

    def validate_key(self) -> None:
        if self.key:
            self._fernet()

    def _fernet(self) -> Fernet:
        if not self.key:
            raise RuntimeError("CONFIG_ENCRYPTION_KEY is required to persist runtime credentials")
        try:
            return Fernet(self.key.encode("ascii"))
        except (ValueError, UnicodeEncodeError) as exc:
            raise RuntimeError("CONFIG_ENCRYPTION_KEY must be a valid Fernet key") from exc

    def load(self, base: RuntimeConfig) -> RuntimeConfig:
        if not self.path.exists():
            return base
        try:
            payload = json.loads(self._fernet().decrypt(self.path.read_bytes()))
            return replace(
                base,
                database_url=payload.get("database_url", base.database_url),
                api_token=payload.get("api_token", base.api_token),
                pool_min_size=payload.get("pool_min_size", base.pool_min_size),
                pool_max_size=payload.get("pool_max_size", base.pool_max_size),
            )
        except (InvalidToken, OSError, json.JSONDecodeError, TypeError, ValueError) as exc:
            raise RuntimeError("Could not decrypt runtime config; check CONFIG_ENCRYPTION_KEY and config file integrity") from exc

    def save(self, config: RuntimeConfig) -> None:
        encrypted = self._fernet().encrypt(json.dumps({
            "database_url": config.database_url,
            "api_token": config.api_token,
            "pool_min_size": config.pool_min_size,
            "pool_max_size": config.pool_max_size,
        }, separators=(",", ":")).encode("utf-8"))
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(dir=self.path.parent, prefix=f".{self.path.name}.", delete=False) as temporary:
                temporary_path = temporary.name
                os.chmod(temporary_path, 0o600)
                temporary.write(encrypted)
                temporary.flush()
                os.fsync(temporary.fileno())
            os.replace(temporary_path, self.path)
            os.chmod(self.path, 0o600)
        finally:
            if temporary_path and os.path.exists(temporary_path):
                os.unlink(temporary_path)


def validate_database_url(value: str) -> str:
    cleaned = value.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"postgres", "postgresql"} or not parsed.hostname or not parsed.path.strip("/"):
        raise ValueError("Enter a PostgreSQL/TimescaleDB URL with host and database name")
    if any(char in cleaned for char in "\r\n\x00"):
        raise ValueError("Database URL contains invalid characters")
    return cleaned
