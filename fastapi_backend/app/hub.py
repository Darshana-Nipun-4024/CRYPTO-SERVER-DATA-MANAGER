from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import WebSocket
from starlette.websockets import WebSocketDisconnect

from .settings import settings

logger = logging.getLogger(__name__)


class TelemetryHub:
    """Bounded per-client queues keep slow sockets from blocking ingestion."""

    def __init__(self) -> None:
        self._clients: dict[WebSocket, asyncio.Queue[dict[str, Any]]] = {}
        self._writers: dict[WebSocket, asyncio.Task] = {}

    @property
    def client_count(self) -> int:
        return len(self._clients)

    async def connect(
        self,
        websocket: WebSocket,
        initial_events: list[dict[str, Any]] | None = None,
        *,
        accepted: bool = False,
    ) -> None:
        if not accepted:
            await websocket.accept()
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=settings.websocket_queue_size)
        for event in initial_events or []:
            queue.put_nowait(event)
        self._clients[websocket] = queue
        self._writers[websocket] = asyncio.create_task(self._writer(websocket, queue))

    async def disconnect(self, websocket: WebSocket) -> None:
        self._clients.pop(websocket, None)
        task = self._writers.pop(websocket, None)
        if task:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    async def send_to(self, websocket: WebSocket, event: dict[str, Any]) -> None:
        queue = self._clients.get(websocket)
        if queue is None:
            return
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            await self.disconnect(websocket)
            try:
                await websocket.close(code=1013, reason="Client cannot keep up")
            except Exception:
                pass

    async def broadcast(self, event: dict[str, Any]) -> None:
        slow_clients: list[WebSocket] = []
        for websocket, queue in tuple(self._clients.items()):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                slow_clients.append(websocket)
        for websocket in slow_clients:
            logger.warning("Closing slow telemetry WebSocket client")
            await self.disconnect(websocket)
            try:
                await websocket.close(code=1013, reason="Client cannot keep up")
            except Exception:
                pass

    async def close_all(self) -> None:
        clients = tuple(self._clients)
        for websocket in clients:
            await self.disconnect(websocket)
            try:
                await websocket.close(code=1001, reason="Server shutting down")
            except Exception:
                pass

    async def _writer(self, websocket: WebSocket, queue: asyncio.Queue[dict[str, Any]]) -> None:
        try:
            while True:
                event = await queue.get()
                try:
                    await websocket.send_json(event)
                finally:
                    queue.task_done()
        except (WebSocketDisconnect, RuntimeError):
            self._clients.pop(websocket, None)
            self._writers.pop(websocket, None)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Telemetry WebSocket writer failed")
            self._clients.pop(websocket, None)
            self._writers.pop(websocket, None)
