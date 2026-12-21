#!/usr/bin/env python3
"""Low-overhead async telemetry collector for the CSDM FastAPI ingestion API.

The three optional source endpoints should return JSON shaped as:
  nodes:  {"nodes": [{"node_id", "chain", "status", "current_height", ...}]}
  queue:  {"queues": [{"queue_name", "queued_count", "active_count", ...}]}
  coins:  {"streams": [{"coin", "direction", "bytes_per_second", "bytes_count"}]}
See backend/README.md for complete examples and configuration.
"""
from __future__ import annotations

import asyncio
import logging
import os
import signal
import socket
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid5

import httpx
import psutil
from dotenv import load_dotenv

load_dotenv()
LOG = logging.getLogger("csdm.telemetry_agent")
VALID_NODE_STATES = {"syncing", "synced", "stalled", "offline", "error"}
VALID_DIRECTIONS = {"ingest", "egress"}


def env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


def env_float(name: str, default: float, minimum: float, maximum: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
    except ValueError as exc:
        raise ValueError(f"{name} must be a number") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


@dataclass(frozen=True, slots=True)
class AgentConfig:
    ingest_url: str
    api_token: str
    source_token: str
    host_id: str
    interval_seconds: float
    request_timeout_seconds: float
    max_source_items: int
    max_batch_records: int
    outbox_capacity: int
    node_status_url: str
    sync_queue_url: str
    coin_streams_url: str

    @classmethod
    def from_env(cls) -> "AgentConfig":
        host = os.getenv("CSDM_HOST_ID", socket.gethostname()).strip()[:128]
        if not host:
            raise ValueError("CSDM_HOST_ID cannot be empty")
        ingest_url = os.getenv(
            "TELEMETRY_API_URL", "http://127.0.0.1:8000/api/v1/ingest/batch"
        ).strip()
        parsed_ingest = urlsplit(ingest_url)
        if parsed_ingest.scheme not in {"http", "https"} or not parsed_ingest.netloc:
            raise ValueError("TELEMETRY_API_URL must be an absolute http(s) URL")
        if parsed_ingest.username or parsed_ingest.password or parsed_ingest.query or parsed_ingest.fragment:
            raise ValueError("TELEMETRY_API_URL must not contain credentials, query parameters, or fragments")
        sources = {
            "NODE_STATUS_URL": os.getenv("NODE_STATUS_URL", "").strip(),
            "SYNC_QUEUE_URL": os.getenv("SYNC_QUEUE_URL", "").strip(),
            "COIN_STREAMS_URL": os.getenv("COIN_STREAMS_URL", "").strip(),
        }
        for name, url in sources.items():
            if url and (urlsplit(url).scheme not in {"http", "https"} or not urlsplit(url).netloc):
                raise ValueError(f"{name} must be an absolute http(s) URL")
        return cls(
            ingest_url=ingest_url,
            api_token=os.getenv("TELEMETRY_API_TOKEN", "").strip(),
            source_token=os.getenv("SOURCE_API_TOKEN", "").strip(),
            host_id=host,
            interval_seconds=env_float("AGENT_INTERVAL_SECONDS", 10, 1, 3600),
            request_timeout_seconds=env_float("AGENT_REQUEST_TIMEOUT_SECONDS", 4, 0.2, 60),
            max_source_items=env_int("AGENT_MAX_SOURCE_ITEMS", 2000, 1, 5000),
            max_batch_records=env_int("MAX_INGEST_REQUEST_ITEMS", 5000, 1, 5000),
            outbox_capacity=env_int("AGENT_OUTBOX_CAPACITY", 4, 1, 100),
            node_status_url=sources["NODE_STATUS_URL"],
            sync_queue_url=sources["SYNC_QUEUE_URL"],
            coin_streams_url=sources["COIN_STREAMS_URL"],
        )


class TelemetryAgent:
    """Samples local host metrics and polls optional node-manager JSON endpoints."""

    def __init__(self, config: AgentConfig) -> None:
        self.config = config
        self._stop = asyncio.Event()
        self._outbox: deque[dict[str, Any]] = deque(maxlen=config.outbox_capacity)
        self._last_disk_counters: dict[str, Any] = {}
        self._last_disk_sample = time.monotonic()
        self._next_send_at = 0.0
        self._send_backoff = 1.0
        self._dropped_batches = 0

    async def run(self) -> None:
        limits = httpx.Limits(max_connections=4, max_keepalive_connections=2, keepalive_expiry=30)
        timeout = httpx.Timeout(self.config.request_timeout_seconds, connect=min(2.0, self.config.request_timeout_seconds))
        headers = {"Authorization": f"Bearer {self.config.api_token}"} if self.config.api_token else {}
        source_headers = {"Authorization": f"Bearer {self.config.source_token}"} if self.config.source_token else {}
        async with httpx.AsyncClient(limits=limits, timeout=timeout, headers=headers) as ingest_client, \
                   httpx.AsyncClient(limits=limits, timeout=timeout, headers=source_headers) as source_client:
            psutil.cpu_percent(interval=None)  # prime the non-blocking CPU delta sampler
            LOG.info("telemetry agent started host=%s interval=%ss", self.config.host_id, self.config.interval_seconds)
            while not self._stop.is_set():
                started = time.monotonic()
                try:
                    payload = await self.collect(source_client)
                    if self._outbox.maxlen and len(self._outbox) == self._outbox.maxlen:
                        self._dropped_batches += 1
                    self._outbox.append(payload)
                    if self._dropped_batches:
                        LOG.warning("bounded outbox dropped %d old telemetry batch(es)", self._dropped_batches)
                        self._dropped_batches = 0
                    await self._flush_one(ingest_client)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    LOG.exception("telemetry sampling cycle failed")
                remaining = max(0, self.config.interval_seconds - (time.monotonic() - started))
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=remaining)
                except TimeoutError:
                    pass
            # Best-effort graceful drain; bounded by the configured request timeout.
            while self._outbox:
                if not await self._flush_one(ingest_client):
                    break

    def stop(self) -> None:
        self._stop.set()

    async def collect(self, client: httpx.AsyncClient) -> dict[str, Any]:
        sampled_at = datetime.now(timezone.utc).isoformat()
        system, storage = await asyncio.to_thread(self._collect_host)
        node_result, queue_result, stream_result = await asyncio.gather(
            self._get_json(client, self.config.node_status_url),
            self._get_json(client, self.config.sync_queue_url),
            self._get_json(client, self.config.coin_streams_url),
        )
        payload = {
            "system": [system],
            "storage": storage,
            "node_sync": self._node_samples(node_result, sampled_at),
            "sync_queue": self._queue_samples(queue_result, sampled_at),
            "streams": self._stream_samples(stream_result, sampled_at),
        }
        remaining = self.config.max_batch_records
        for category in ("system", "storage", "node_sync", "sync_queue", "streams"):
            payload[category] = payload[category][:remaining]
            remaining -= len(payload[category])
        count = sum(len(values) for values in payload.values())
        if count == 0:
            raise RuntimeError("collector produced an empty telemetry batch")
        return payload

    def _collect_host(self) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        now = datetime.now(timezone.utc).isoformat()
        memory = psutil.virtual_memory()
        try:
            load_1m = max(0.0, float(os.getloadavg()[0]))
        except (AttributeError, OSError):
            load_1m = 0.0
        system = {
            "host_id": self.config.host_id,
            "cpu_percent": round(float(psutil.cpu_percent(interval=None)), 2),
            "memory_total_bytes": int(memory.total),
            "memory_used_bytes": int(memory.used),
            "load_1m": round(load_1m, 3),
            "sampled_at": now,
        }

        elapsed = max(0.001, time.monotonic() - self._last_disk_sample)
        current_counters = psutil.disk_io_counters(perdisk=True) or {}
        storage: list[dict[str, Any]] = []
        seen_mounts: set[str] = set()
        for partition in psutil.disk_partitions(all=False):
            mount = partition.mountpoint
            if mount in seen_mounts:
                continue
            seen_mounts.add(mount)
            try:
                usage = psutil.disk_usage(mount)
            except (PermissionError, OSError):
                continue
            device = partition.device.rsplit("/", 1)[-1]
            counters = current_counters.get(device)
            previous = self._last_disk_counters.get(device)
            read_rate = 0.0
            write_rate = 0.0
            if counters is not None and previous is not None:
                read_rate = max(0.0, (counters.read_bytes - previous.read_bytes) / elapsed)
                write_rate = max(0.0, (counters.write_bytes - previous.write_bytes) / elapsed)
            storage.append({
                "drive_id": str(uuid5(NAMESPACE_URL, f"{self.config.host_id}:{mount}")),
                "drive_name": device or mount,
                "mount_path": mount,
                "capacity_bytes": int(usage.total),
                "used_bytes": int(usage.used),
                "read_bytes_per_second": round(read_rate, 2),
                "write_bytes_per_second": round(write_rate, 2),
                "sampled_at": now,
            })
            if len(storage) >= self.config.max_source_items:
                break
        self._last_disk_counters = current_counters
        self._last_disk_sample = time.monotonic()
        return system, storage

    async def _get_json(self, client: httpx.AsyncClient, url: str) -> dict[str, Any]:
        if not url:
            return {}
        try:
            response = await client.get(url)
            response.raise_for_status()
            body = response.json()
            if not isinstance(body, dict):
                raise ValueError("source endpoint must return a JSON object")
            return body
        except (httpx.HTTPError, ValueError) as exc:
            LOG.warning("source endpoint unavailable (%s)", type(exc).__name__)
            return {}

    def _bounded_items(self, body: dict[str, Any], field: str) -> list[dict[str, Any]]:
        items = body.get(field, [])
        if not isinstance(items, list):
            LOG.warning("source field %s must be a list", field)
            return []
        return [item for item in items[: self.config.max_source_items] if isinstance(item, dict)]

    def _node_samples(self, body: dict[str, Any], sampled_at: str) -> list[dict[str, Any]]:
        results = []
        for item in self._bounded_items(body, "nodes"):
            node_id, chain = item.get("node_id"), item.get("chain")
            state = str(item.get("status", "offline")).lower()
            if not node_id or not chain or state not in VALID_NODE_STATES:
                continue
            try:
                current = max(0, int(item.get("current_height", 0)))
                target = max(current, int(item.get("target_height", 0)))
                results.append({
                    "node_id": str(node_id)[:128], "chain": str(chain)[:64], "status": state,
                    "current_height": current, "target_height": target,
                    "peer_count": max(0, int(item.get("peer_count", 0))),
                    "sync_lag_seconds": max(0.0, float(item.get("sync_lag_seconds", 0))),
                    "observed_at": sampled_at,
                })
            except (TypeError, ValueError):
                LOG.debug("skipping malformed node status record")
        return results

    def _queue_samples(self, body: dict[str, Any], sampled_at: str) -> list[dict[str, Any]]:
        results = []
        for item in self._bounded_items(body, "queues"):
            name = item.get("queue_name")
            if not name:
                continue
            try:
                results.append({
                    "queue_name": str(name)[:128],
                    "queued_count": max(0, int(item.get("queued_count", 0))),
                    "active_count": max(0, int(item.get("active_count", 0))),
                    "failed_count": max(0, int(item.get("failed_count", 0))),
                    "oldest_wait_seconds": max(0.0, float(item.get("oldest_wait_seconds", 0))),
                    "sampled_at": sampled_at,
                })
            except (TypeError, ValueError):
                LOG.debug("skipping malformed sync queue record")
        return results

    def _stream_samples(self, body: dict[str, Any], sampled_at: str) -> list[dict[str, Any]]:
        results = []
        for item in self._bounded_items(body, "streams"):
            direction = str(item.get("direction", "")).lower()
            coin = str(item.get("coin", "UNKNOWN")).upper()
            if direction not in VALID_DIRECTIONS or not coin:
                continue
            try:
                results.append({
                    "direction": direction,
                    "coin": coin[:16],
                    "bytes_per_second": max(0.0, float(item.get("bytes_per_second", 0))),
                    "bytes_count": max(0, int(item.get("bytes_count", 0))),
                    "recorded_at": sampled_at,
                })
            except (TypeError, ValueError):
                LOG.debug("skipping malformed coin stream record")
        return results

    async def _flush_one(self, client: httpx.AsyncClient) -> bool:
        if not self._outbox:
            return True
        now = time.monotonic()
        if now < self._next_send_at:
            return False
        try:
            response = await client.post(self.config.ingest_url, json=self._outbox[0])
            response.raise_for_status()
            self._outbox.popleft()
            self._send_backoff = 1.0
            self._next_send_at = 0.0
            return True
        except (httpx.HTTPError, ValueError) as exc:
            self._next_send_at = now + self._send_backoff
            LOG.warning("ingest failed; retaining bounded batch for retry in %.1fs (%s)", self._send_backoff, type(exc).__name__)
            self._send_backoff = min(self._send_backoff * 2, 60.0)
            return False


async def main() -> None:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    agent = TelemetryAgent(AgentConfig.from_env())
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, agent.stop)
        except NotImplementedError:
            pass
    await agent.run()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
    except Exception as exc:
        LOG.error("telemetry agent stopped: %s", exc)
        raise
