import asyncio

import pytest

from flaggraph.config import load_settings
from flaggraph.mcp_server import build_server


def test_tools_and_read_only_query(demo_copy, tmp_path):
    server = build_server(load_settings(demo_copy), tmp_path / "mcp.rl")

    async def run():
        names = {t.name for t in await server.list_tools()}
        assert {"stale_flags", "cleanup_plan", "function_context", "verify_cleanup", "graph_query"} <= names
        result = await server.call_tool("function_context", {"name": "processOrder"})
        assert "replayOrder" in str(result)
        with pytest.raises(Exception):  # noqa: B017 - any refusal is fine
            await server.call_tool("graph_query", {"cypher": "MATCH (n) DETACH DELETE n"})

    asyncio.run(run())
