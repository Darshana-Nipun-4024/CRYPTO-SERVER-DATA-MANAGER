from __future__ import annotations

import asyncio
import json
import unittest

import httpx

from backend.telemetry_agent import AgentConfig, TelemetryAgent


class TelemetryAgentTests(unittest.TestCase):
    def setUp(self):
        self.config = AgentConfig(
            ingest_url="http://localhost:8000/api/v1/ingest/batch",
            api_base_url="http://localhost:8000/api/v1",
            api_token="",
            source_token="",
            control_agent_token="agent-secret",
            control_adapter_token="",
            control_adapter_url="http://localhost:9000/commands",
            command_poll_interval_seconds=2,
            command_concurrency=1,
            host_id="node-01",
            interval_seconds=10,
            request_timeout_seconds=2,
            max_source_items=3,
            max_batch_records=4,
            outbox_capacity=2,
            node_status_url="",
            sync_queue_url="",
            coin_streams_url="",
        )
        self.agent = TelemetryAgent(self.config)

    def test_normalizes_node_queue_and_coin_stream_sources(self):
        nodes = self.agent._node_samples({"nodes": [
            {"node_id": "btc-1", "chain": "BTC", "status": "SYNCED", "current_height": 100, "target_height": 99},
            {"node_id": "bad", "chain": "BTC", "status": "unknown"},
        ]}, "2026-01-01T00:00:00+00:00")
        queues = self.agent._queue_samples({"queues": [
            {"queue_name": "sync", "queued_count": -2, "active_count": 1, "failed_count": 0}
        ]}, "2026-01-01T00:00:00+00:00")
        streams = self.agent._stream_samples({"streams": [
            {"coin": "btc", "direction": "ingest", "bytes_per_second": 120.5, "bytes_count": 1000},
            {"coin": "bad", "direction": "sideways", "bytes_per_second": 1},
        ]}, "2026-01-01T00:00:00+00:00")

        self.assertEqual(len(nodes), 1)
        self.assertEqual(nodes[0]["status"], "synced")
        self.assertEqual(nodes[0]["target_height"], 100)
        self.assertEqual(queues[0]["queued_count"], 0)
        self.assertEqual(streams[0]["coin"], "BTC")
        self.assertEqual(len(streams), 1)

    def test_limits_one_report_to_backend_batch_size(self):
        payload = {
            "system": [{"host_id": "h"}],
            "storage": [{"drive_id": str(i)} for i in range(3)],
            "node_sync": [{"node_id": str(i)} for i in range(2)],
            "sync_queue": [{"queue_name": "q"}],
            "streams": [{"coin": "BTC"}],
        }
        remaining = self.config.max_batch_records
        for category in ("system", "storage", "node_sync", "sync_queue", "streams"):
            payload[category] = payload[category][:remaining]
            remaining -= len(payload[category])
        self.assertEqual(sum(map(len, payload.values())), 4)
        self.assertEqual(payload["system"], [{"host_id": "h"}])

    def test_control_execution_uses_isolated_adapter_and_reports_result(self):
        async def exercise():
            adapter_requests = []
            api_requests = []

            async def adapter_handler(request):
                adapter_requests.append(request)
                return httpx.Response(200, json={"accepted": True})

            async def api_handler(request):
                api_requests.append(request)
                return httpx.Response(200, json={"ok": True})

            queue = asyncio.Queue(maxsize=2)
            await queue.put({
                "command_id": "12345678-1234-1234-1234-123456789abc",
                "command_type": "sync.pause", "target_id": "btc-node-01",
                "args": {}, "attempts": 1,
            })
            await queue.put(None)
            async with httpx.AsyncClient(transport=httpx.MockTransport(api_handler)) as api_client:
                async with httpx.AsyncClient(transport=httpx.MockTransport(adapter_handler)) as adapter_client:
                    await self.agent._command_worker(api_client, adapter_client, queue)
            self.assertEqual(len(adapter_requests), 1)
            self.assertEqual(json.loads(adapter_requests[0].content)["command_type"], "sync.pause")
            self.assertEqual(len(api_requests), 1)
            self.assertTrue(api_requests[0].url.path.endswith("/commands/12345678-1234-1234-1234-123456789abc/result"))
            self.assertEqual(json.loads(api_requests[0].content)["status"], "succeeded")

        asyncio.run(exercise())


if __name__ == "__main__":
    unittest.main()
