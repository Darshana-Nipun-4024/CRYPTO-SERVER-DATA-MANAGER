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
from urllib.parse import urlencode, urlsplit, urlunsplit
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
    api_base_url: str
    api_token: str
    source_token: str
    control_agent_token: str
    control_adapter_token: str
    control_adapter_url: str
    command_poll_interval_seconds: float
    command_concurrency: int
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
        configured_api_base = os.getenv("TELEMETRY_API_BASE_URL", "").strip()
        if configured_api_base:
            parsed_base = urlsplit(configured_api_base)
            if parsed_base.scheme not in {"http", "https"} or not parsed_base.netloc or parsed_base.username or parsed_base.password or parsed_base.query or parsed_base.fragment:
                raise ValueError("TELEMETRY_API_BASE_URL must be an absolute credential-free http(s) URL")
            api_base_url = configured_api_base.rstrip("/")
        else:
            suffix = "/ingest/batch"
            path = parsed_ingest.path[:-len(suffix)] if parsed_ingest.path.endswith(suffix) else parsed_ingest.path.rsplit("/", 1)[0]
            api_base_url = urlunsplit((parsed_ingest.scheme, parsed_ingest.netloc, path.rstrip("/"), "", ""))
        control_adapter_url = os.getenv("NODE_CONTROL_URL", "").strip()
        if control_adapter_url:
            parsed_control = urlsplit(control_adapter_url)
            if parsed_control.scheme not in {"http", "https"} or not parsed_control.netloc:
                raise ValueError("NODE_CONTROL_URL must be an absolute http(s) URL")
            if parsed_control.username or parsed_control.password or parsed_control.query or parsed_control.fragment:
                raise ValueError("NODE_CONTROL_URL must not include credentials, query parameters, or fragments")
        control_agent_token = os.getenv("CONTROL_AGENT_TOKEN", "").strip()
        if control_adapter_url and not control_agent_token:
            raise ValueError("CONTROL_AGENT_TOKEN is required when NODE_CONTROL_URL enables command processing")
        sources = {
            "NODE_STATUS_URL": os.getenv("NODE_STATUS_URL", "").strip(),
            "SYNC_QUEUE_URL": os.getenv("SYNC_QUEUE_URL", "").strip(),
            "COIN_STREAMS_URL": os.getenv("COIN_STREAMS_URL", "").strip(),
        }
        for name, url in sources.items():
            parsed = urlsplit(url) if url else None
            if parsed and (parsed.scheme not in {"http", "https"} or not parsed.netloc):
                raise ValueError(f"{name} must be an absolute http(s) URL")
            if parsed and (parsed.username or parsed.password or parsed.query or parsed.fragment):
                raise ValueError(f"{name} must not include credentials, query parameters, or fragments")
        return cls(
            ingest_url=ingest_url,
            api_base_url=api_base_url,
            api_token=os.getenv("TELEMETRY_API_TOKEN", "").strip(),
            source_token=os.getenv("SOURCE_API_TOKEN", "").strip(),
            control_agent_token=control_agent_token,
            control_adapter_token=os.getenv("NODE_CONTROL_TOKEN", "").strip(),
            control_adapter_url=control_adapter_url,
            command_poll_interval_seconds=env_float("COMMAND_POLL_INTERVAL_SECONDS", 3, 1, 60),
            command_concurrency=env_int("COMMAND_CONCURRENCY", 2, 1, 8),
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
        control_headers = {"X-Control-Agent-Token": self.config.control_agent_token} if self.config.control_agent_token else {}
        adapter_headers = {"Authorization": f"Bearer {self.config.control_adapter_token}"} if self.config.control_adapter_token else {}
        async with (
            httpx.AsyncClient(limits=limits, timeout=timeout, headers=headers) as ingest_client,
            httpx.AsyncClient(limits=limits, timeout=timeout, headers=source_headers) as source_client,
            httpx.AsyncClient(limits=limits, timeout=timeout, headers=control_headers) as control_client,
            httpx.AsyncClient(limits=limits, timeout=timeout, headers=adapter_headers) as adapter_client,
        ):
            command_queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(maxsize=32)
            workers: list[asyncio.Task] = []
            poller: asyncio.Task | None = None
            if self.config.control_adapter_url:
                poller = asyncio.create_task(self._poll_commands(control_client, command_queue), name="csdm-command-poller")
                workers = [
                    asyncio.create_task(self._command_worker(control_client, adapter_client, command_queue), name=f"csdm-command-worker-{index}")
                    for index in range(self.config.command_concurrency)
                ]
            elif self.config.api_token:
                LOG.info("command polling disabled; set NODE_CONTROL_URL to enable the isolated control adapter")
            try:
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
                while self._outbox:
                    if not await self._flush_one(ingest_client):
                        break
            finally:
                if poller is not None:
                    poller.cancel()
                    await asyncio.gather(poller, return_exceptions=True)
                if workers:
                    try:
                        await asyncio.wait_for(command_queue.join(), timeout=self.config.request_timeout_seconds * 2)
                        for _ in workers:
                            command_queue.put_nowait(None)
                        await asyncio.wait_for(asyncio.gather(*workers), timeout=self.config.request_timeout_seconds * 2)
                    except TimeoutError:
                        for worker in workers:
                            worker.cancel()
                        await asyncio.gather(*workers, return_exceptions=True)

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

    async def _poll_commands(
        self,
        api_client: httpx.AsyncClient,
        command_queue: asyncio.Queue[dict[str, Any] | None],
    ) -> None:
        while not self._stop.is_set():
            free_slots = command_queue.maxsize - command_queue.qsize()
            if free_slots > 0:
                params = urlencode({"agent_id": self.config.host_id, "limit": min(8, free_slots)})
                try:
                    response = await api_client.post(f"{self.config.api_base_url}/agents/commands/poll?{params}")
                    response.raise_for_status()
                    result = response.json()
                    for command in result.get("data", []) if isinstance(result, dict) else []:
                        if isinstance(command, dict):
                            command_queue.put_nowait(command)
                except (httpx.HTTPError, ValueError, asyncio.QueueFull) as exc:
                    LOG.warning("command poll failed (%s)", type(exc).__name__)
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=self.config.command_poll_interval_seconds)
            except TimeoutError:
                pass

    async def _command_worker(
        self,
        api_client: httpx.AsyncClient,
        adapter_client: httpx.AsyncClient,
        command_queue: asyncio.Queue[dict[str, Any] | None],
    ) -> None:
        while True:
            command = await command_queue.get()
            try:
                if command is None:
                    return
                command_id = str(command.get("command_id", ""))
                result: dict[str, Any] = {}
                status_value = "succeeded"
                detail = ""
                try:
                    response = await adapter_client.post(
                        self.config.control_adapter_url,
                        json={
                            "command_id": command_id,
                            "command_type": command.get("command_type"),
                            "target_id": command.get("target_id"),
                            "args": command.get("args", {}),
                            "attempt": command.get("attempts", 1),
                            "agent_id": self.config.host_id,
                        },
                        headers={"Idempotency-Key": command_id},
                    )
                    response.raise_for_status()
                    try:
                        body = response.json()
                        result = body if isinstance(body, dict) else {"response": body}
                    except ValueError:
                        result = {"accepted": True, "http_status": response.status_code}
                except (httpx.HTTPError, ValueError) as exc:
                    status_value = "failed"
                    detail = f"Control adapter request failed ({type(exc).__name__})"
                    LOG.warning("command %s failed at control adapter (%s)", command_id, type(exc).__name__)
                await self._report_command(api_client, command_id, status_value, result, detail)
            except asyncio.CancelledError:
                raise
            except Exception:
                LOG.exception("unexpected command-worker error")
            finally:
                command_queue.task_done()

    async def _report_command(
        self,
        api_client: httpx.AsyncClient,
        command_id: str,
        command_status: str,
        result: dict[str, Any],
        detail: str,
    ) -> None:
        if not command_id:
            LOG.error("refusing to report command result without command_id")
            return
        params = urlencode({"agent_id": self.config.host_id})
        try:
            response = await api_client.post(
                f"{self.config.api_base_url}/agents/commands/{command_id}/result?{params}",
                json={"status": command_status, "result": result, "detail": detail},
            )
            response.raise_for_status()
        except httpx.HTTPError as exc:
            LOG.warning("could not report command result id=%s (%s); lease retry will recover it", command_id, type(exc).__name__)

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
