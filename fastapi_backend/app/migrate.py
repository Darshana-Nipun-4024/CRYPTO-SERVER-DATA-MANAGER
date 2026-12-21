from __future__ import annotations

import asyncio
import logging
from pathlib import Path

import asyncpg

from .settings import settings

logging.basicConfig(level=logging.INFO)
SCHEMA_PATH = Path(__file__).resolve().parents[1] / "sql" / "schema.sql"


async def migrate() -> None:
    settings.validate_runtime()
    connection = await asyncpg.connect(
        dsn=settings.database_url,
        command_timeout=settings.pool_command_timeout,
        statement_cache_size=0,
        server_settings={"application_name": "csdm-fastapi-migrate"},
    )
    try:
        await connection.execute(SCHEMA_PATH.read_text(encoding="utf-8"))
        extension = await connection.fetchval("SELECT extversion FROM pg_extension WHERE extname='timescaledb'")
        if not extension:
            raise RuntimeError("TimescaleDB extension was not installed")
        logging.info("TimescaleDB schema applied; extension version %s", extension)
    finally:
        await connection.close()


if __name__ == "__main__":
    asyncio.run(migrate())
