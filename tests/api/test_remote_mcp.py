"""Проверка удалённого MCP с действующими правами проекта и загрузкой ZIP."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from review_platform.time import utcnow
from sqlalchemy import text
from sqlalchemy.orm import Session

from .test_sites import archive, new_user


def issue(client, project, scopes):
    response = client.post(
        "/api/tokens",
        json={"name": "Проверка MCP", "projectIds": [project["id"]], "scopes": scopes},
    )
    assert response.status_code == 201, response.text
    return response.json()


def rpc(client, method, params, token=None, **headers):
    headers = {"Accept": "application/json, text/event-stream", **headers}
    if token:
        headers["Authorization"] = "Bearer " + token["secret"]
    return client.post(
        "/mcp",
        headers=headers,
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
    )


def tool(client, token, tool_name, **arguments):
    response = rpc(client, "tools/call", {"name": tool_name, "arguments": arguments}, token)
    assert response.status_code == 200, response.text
    return response.json()["result"]


def stage(client, project, content=None, token=None):
    return client.post(
        f"/api/v1/projects/{project['id']}/site-uploads",
        headers={"Authorization": "Bearer " + token["secret"]} if token else {},
        files={
            "file": (
                "sample.zip",
                content
                if content is not None
                else archive(**{"index.html": "<title>Прототип</title>"}),
                "application/zip",
            )
        },
    )


def test_remote_initialization_authentication_and_isolation(api, project):
    client, _ = api
    second = client.post("/api/projects", json={"name": "Второй проект"}).json()
    token = issue(client, project, ["comments:read"])
    other = issue(client, second, ["comments:read"])
    params = {
        "protocolVersion": "2025-11-25",
        "capabilities": {},
        "clientInfo": {"name": "test", "version": "1"},
    }
    no_token = rpc(client, "initialize", params)
    assert no_token.status_code == 401
    assert no_token.headers["www-authenticate"] == "Bearer"
    assert rpc(client, "initialize", params, Origin="null").status_code == 403
    assert rpc(client, "initialize", params, token, Origin="null").status_code == 403
    assert rpc(client, "initialize", params, token, Host="other.example").status_code == 421
    initialized = rpc(client, "initialize", params, token)
    assert initialized.status_code == 200, initialized.text
    assert "tools" in initialized.json()["result"]["capabilities"]
    assert "mcp-session-id" not in initialized.headers
    listed = rpc(client, "tools/list", {}, token).json()["result"]["tools"]
    publication = next(entry for entry in listed if entry["name"] == "publish_site")
    assert "upload_id" in publication["inputSchema"]["properties"]
    assert "archive_path" not in publication["inputSchema"]["properties"]

    def list_ids(credential):
        result = tool(client, credential, "list_projects")
        assert not result.get("isError"), result
        return [row["id"] for row in result["structuredContent"]["result"]]

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(list_ids, [token, other] * 3)) == [[project["id"]], [second["id"]]] * 3
    assert client.delete("/api/tokens/" + token["id"]).status_code == 204
    assert rpc(client, "tools/list", {}, token).status_code == 401


def test_zip_stage_scope_ownership_expiration_and_publish(api, project):
    client, app = api
    second = client.post("/api/projects", json={"name": "Второй проект"}).json()
    publisher = issue(client, project, ["sites:publish"])
    reader = issue(client, project, ["comments:read"])
    outsider = issue(client, second, ["sites:publish"])
    assert stage(client, project, b"wrong archive").status_code == 415
    assert stage(client, project, token=reader).status_code == 403
    assert stage(client, project, token=outsider).status_code == 404
    response = stage(client, project)
    assert response.status_code == 201, response.text
    upload_id = response.json()["id"]
    assert client.get(f"/api/v1/projects/{project['id']}/sites").json() == []
    args = {"project_id": project["id"], "name": "Прототип", "upload_id": upload_id}
    assert tool(client, reader, "publish_site", **args)["isError"]
    assert tool(client, outsider, "publish_site", **args)["isError"]
    assert tool(client, outsider, "publish_site", **(args | {"project_id": second["id"]}))[
        "isError"
    ]
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = list(
            pool.map(lambda _: tool(client, publisher, "publish_site", **args, spa=True), range(2))
        )
    assert sum(not attempt.get("isError") for attempt in attempts) == 1
    published = next(attempt for attempt in attempts if not attempt.get("isError"))
    first = published["structuredContent"]
    assert first["url"] == f"http://testserver/sites/{first['id']}/"
    assert first["spa"]
    assert tool(client, publisher, "publish_site", **args)["isError"]
    update_id = stage(client, project, token=publisher).json()["id"]
    update = tool(
        client, publisher, "publish_site", **(args | {"upload_id": update_id}), site_id=first["id"]
    )
    assert update["structuredContent"]["version"] == 2
    assert update["structuredContent"]["url"] == first["url"]

    expired = stage(client, project).json()["id"]
    with Session(app.state.engine) as db:
        db.execute(
            text("UPDATE site_uploads SET expires_at = :past WHERE id = :id"),
            {"past": utcnow() - timedelta(seconds=1), "id": expired},
        )
        db.commit()
    assert tool(client, publisher, "publish_site", **(args | {"upload_id": expired}))["isError"]


def test_archive_cannot_be_consumed_by_another_owner_or_after_role_change(api, project):
    client, app = api
    member, user_id = new_user(client, app, "mcp-owner@example.test")
    path = f"/api/projects/{project['id']}/members"
    email = "mcp-owner@example.test"
    assert client.post(path, json={"email": email, "role": "owner"}).is_success
    other = issue(member, project, ["sites:publish"])
    uploaded = stage(client, project)
    assert uploaded.is_success
    assert tool(
        client,
        other,
        "publish_site",
        project_id=project["id"],
        name="Проверка",
        upload_id=uploaded.json()["id"],
    )["isError"]
    own = stage(member, project)
    assert own.is_success
    assert client.delete(f"{path}/{user_id}").status_code == 204
    assert tool(
        client,
        other,
        "publish_site",
        project_id=project["id"],
        name="Проверка",
        upload_id=own.json()["id"],
    )["isError"]
