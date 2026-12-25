"""Проверка настоящего MCP stdio с API и отдельной схемой PostgreSQL."""

import asyncio
import socket
import sys
import threading
import time
from pathlib import Path

import uvicorn
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from .test_sites import archive


def test_publish_replace_list_and_unpublish_over_stdio(api, project, tmp_path):
    client, app = api
    token = client.post(
        "/api/tokens",
        json={
            "name": "Проверка MCP",
            "projectIds": [project["id"]],
            "scopes": ["sites:publish"],
            "expiresInDays": 7,
        },
    )
    assert token.status_code == 201, token.text
    path = tmp_path / "demo.zip"
    path.write_bytes(
        archive(
            **{
                "index.html": "<html><title>Проверка</title></html>",
                "notemora-cover.png": Path("apps/web/public/social-card.png").read_bytes(),
            }
        )
    )
    server = uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="error"))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        runner = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        runner.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started and runner.is_alive() and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.started

            async def tool_flow():
                command = StdioServerParameters(
                    command=sys.executable,
                    args=["-m", "review_mcp.server"],
                    env={"REVIEW_SERVICE_URL": origin, "REVIEW_TOKEN": token.json()["secret"]},
                )
                async with (
                    stdio_client(command) as (read, write),
                    ClientSession(read, write) as mcp,
                ):
                    await mcp.initialize()
                    tools = {item.name for item in (await mcp.list_tools()).tools}
                    assert {
                        "publish_site",
                        "get_site_quotas",
                        "list_sites",
                        "unpublish_site",
                        "move_site",
                        "set_site_owner",
                        "set_site_duration",
                        "list_my_work",
                        "set_site_public",
                        "compare_site_versions",
                    } <= tools
                    arguments = {
                        "project_id": project["id"],
                        "name": "Демо",
                        "archive_path": str(path),
                        "duration_days": 0,
                    }
                    quotas = await mcp.call_tool("get_site_quotas", {"project_id": project["id"]})
                    assert quotas.structuredContent["versionDays"] == 30
                    created = await mcp.call_tool("publish_site", arguments)
                    assert not created.isError, created.content
                    first = created.structuredContent
                    assert first["coverPath"] == "notemora-cover.png"
                    assert first["expiresAt"] is None
                    assert first["url"] == f"http://testserver/sites/{first['id']}/"
                    assert first["owner"] == {
                        "id": client.get("/api/auth/me").json()["user"]["id"],
                        "name": "Владелец",
                    }
                    updated = await mcp.call_tool(
                        "publish_site", {**arguments, "site_id": first["id"]}
                    )
                    assert not updated.isError, updated.content
                    assert updated.structuredContent["version"] == 2
                    assert updated.structuredContent["url"] == first["url"]
                    listing = await mcp.call_tool("list_sites", {"project_id": project["id"]})
                    assert not listing.isError
                    assert updated.structuredContent["owner"] == first["owner"]
                    assert listing.structuredContent["result"][0]["owner"] == first["owner"]
                    assert listing.structuredContent["result"][0]["id"] == first["id"]
                    removed = await mcp.call_tool(
                        "unpublish_site", {"project_id": project["id"], "site_id": first["id"]}
                    )
                    assert not removed.isError
                    assert (
                        client.post(
                            "/api/site-access/sandbox", json={"siteId": first["id"]}
                        ).status_code
                        == 404
                    )

            asyncio.run(asyncio.wait_for(tool_flow(), timeout=20))
        finally:
            server.should_exit = True
            runner.join(5)
