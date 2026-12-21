from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest
from cryptography.fernet import Fernet
from httpx import ASGITransport, AsyncClient

os.environ.setdefault("TIMESCALEDB_URL", "postgresql://test:test@127.0.0.1:5432/test")
os.environ["TELEMETRY_API_TOKEN"] = "test-token-that-is-long-enough-for-api"
os.environ["APP_ENV"] = "test"

from app.main import app  # noqa: E402
from app.runtime_config import RuntimeConfig, RuntimeConfigStore  # noqa: E402


TOKEN = "test-token-that-is-long-enough-for-api"


def test_encrypted_runtime_config_round_trips_without_exposing_secrets(tmp_path: Path):
    key = Fernet.generate_key().decode()
    path = tmp_path / "private" / "runtime.enc"
    config = RuntimeConfig(
        database_url="postgresql://operator:secret@db.example.test:5432/telemetry",
        api_token="a-long-private-api-token-value",
        pool_min_size=3,
        pool_max_size=27,
    )
    store = RuntimeConfigStore(path=path, key=key)
    store.save(config)

    encrypted_file = path.read_bytes()
    assert b"operator" not in encrypted_file
    assert b"secret" not in encrypted_file
    assert b"a-long-private" not in encrypted_file
    assert store.load(RuntimeConfig("", "", 2, 20)) == config
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_runtime_config_rejects_wrong_encryption_key(tmp_path: Path):
    path = tmp_path / "runtime.enc"
    RuntimeConfigStore(path=path, key=Fernet.generate_key().decode()).save(RuntimeConfig("", "", 2, 20))
    with pytest.raises(RuntimeError, match="Could not decrypt runtime config"):
        RuntimeConfigStore(path=path, key=Fernet.generate_key().decode()).load(RuntimeConfig("", "", 2, 20))


def test_database_url_validator_rejects_non_postgres_and_missing_database():
    from app.runtime_config import validate_database_url

    with pytest.raises(ValueError):
        validate_database_url("https://db.example.test/telemetry")
    with pytest.raises(ValueError):
        validate_database_url("postgresql://db.example.test")


@pytest.mark.asyncio
async def test_settings_patch_rotates_token_and_persists_without_returning_secrets(tmp_path: Path):
    old_runtime = getattr(app.state, "runtime_config", None)
    old_store = getattr(app.state, "config_store", None)
    old_pool = getattr(app.state, "pool", None)
    store = RuntimeConfigStore(path=tmp_path / "runtime.enc", key=Fernet.generate_key().decode())
    app.state.runtime_config = RuntimeConfig(
        database_url="postgresql://operator:secret@db.example.test:5432/telemetry",
        api_token=TOKEN,
        pool_min_size=2,
        pool_max_size=20,
    )
    app.state.config_store = store
    new_token = "new-api-token-with-at-least-24-chars"
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.patch(
                "/api/v1/settings",
                headers={"Authorization": f"Bearer {TOKEN}"},
                json={"api_token": new_token},
            )
            old_token_result = await client.get(
                "/api/v1/settings", headers={"Authorization": f"Bearer {TOKEN}"}
            )
            new_token_result = await client.get(
                "/api/v1/settings", headers={"Authorization": f"Bearer {new_token}"}
            )
        assert response.status_code == 200
        assert response.json()["data"]["api_token_configured"] is True
        assert new_token not in response.text
        assert old_token_result.status_code == 401
        assert new_token_result.status_code == 200
        persisted = store.load(RuntimeConfig("", "", 2, 20))
        assert persisted.api_token == new_token
        assert persisted.database_url.endswith("/telemetry")
    finally:
        for key, value in (("runtime_config", old_runtime), ("config_store", old_store), ("pool", old_pool)):
            if value is None:
                if hasattr(app.state, key):
                    delattr(app.state, key)
            else:
                setattr(app.state, key, value)


@pytest.mark.asyncio
async def test_database_change_checks_new_pool_then_swaps_and_closes_old_pool(tmp_path: Path, monkeypatch):
    class Pool:
        def __init__(self, *, new: bool):
            self.new = new
            self.closed = False
            self.calls = 0

        async def fetchval(self, query):
            self.calls += 1
            return "2.14.0" if "extversion" in query else True

        async def close(self):
            self.closed = True

    old_runtime = getattr(app.state, "runtime_config", None)
    old_store = getattr(app.state, "config_store", None)
    old_pool = getattr(app.state, "pool", None)
    active_pool = Pool(new=False)
    replacement_pool = Pool(new=True)
    store = RuntimeConfigStore(path=tmp_path / "runtime.enc", key=Fernet.generate_key().decode())
    app.state.runtime_config = RuntimeConfig("postgresql://old:pw@old.example/db", TOKEN, 2, 20)
    app.state.config_store = store
    app.state.pool = active_pool
    created = {}

    async def create_pool(**kwargs):
        created.update(kwargs)
        return replacement_pool

    monkeypatch.setattr("app.routes.asyncpg.create_pool", create_pool)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.patch(
                "/api/v1/settings",
                headers={"Authorization": f"Bearer {TOKEN}"},
                json={
                    "timescaledb_url": "postgresql://new:secret@new.example/telemetry",
                    "pool_min_size": 4,
                    "pool_max_size": 32,
                },
            )
        assert response.status_code == 200
        assert created["dsn"].endswith("/telemetry")
        assert created["min_size"] == 4 and created["max_size"] == 32
        assert replacement_pool.calls == 2
        assert active_pool.closed is True
        assert app.state.pool is replacement_pool
        assert app.state.runtime_config.database_url.endswith("/telemetry")
    finally:
        for key, value in (("runtime_config", old_runtime), ("config_store", old_store), ("pool", old_pool)):
            if value is None:
                if hasattr(app.state, key):
                    delattr(app.state, key)
            else:
                setattr(app.state, key, value)
