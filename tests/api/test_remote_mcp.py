"""Проверка удалённого MCP с действующими правами проекта и прямой отправкой файлов."""

import asyncio
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from review_mcp.server import mcp
from review_platform.models import PublishedSiteFile
from sqlalchemy.orm import Session

from .test_sites import new_user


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
    local = asyncio.run(mcp.list_tools())
    assert {entry["name"] for entry in listed} == {tool.name for tool in local}
    for spec in local:
        if spec.name != "publish_site":
            assert spec.inputSchema == next(
                t["inputSchema"] for t in listed if t["name"] == spec.name
            )
    publication = next(entry for entry in listed if entry["name"] == "publish_site")
    assert "files" in publication["inputSchema"]["properties"]
    assert "upload_id" not in publication["inputSchema"]["properties"]
    assert "archive_path" not in publication["inputSchema"]["properties"]

    def list_ids(credential):
        result = tool(client, credential, "list_projects")
        assert not result.get("isError"), result
        return [row["id"] for row in result["structuredContent"]["result"]]

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(list_ids, [token, other] * 3)) == [[project["id"]], [second["id"]]] * 3
    assert client.delete("/api/tokens/" + token["id"]).status_code == 204
    assert rpc(client, "tools/list", {}, token).status_code == 401


def test_publish_files_directly_with_mcp_and_update_with_rest(api, project):
    client, app = api
    second = client.post("/api/projects", json={"name": "Второй проект"}).json()
    publisher = issue(client, project, ["sites:publish"])
    reader = issue(client, project, ["comments:read"])
    outsider = issue(client, second, ["sites:publish"])
    cover = Path("apps/web/public/social-card.png").read_bytes()
    files = [
        {"path": "notemora-cover.png", "encoding": "base64", "content": b64encode(cover).decode()},
        {"path": "index.html", "content": "<title>Прототип</title>" + " " * 33000},
        {
            "path": "assets/font.woff2",
            "content": b64encode(bytes(range(256))).decode(),
            "encoding": "base64",
        },
    ]
    args = {"project_id": project["id"], "name": "Прототип", "files": files, "spa": True}
    assert tool(client, reader, "publish_site", **args)["isError"]
    assert tool(client, outsider, "publish_site", **args)["isError"]
    folder = client.post(
        f"/api/v1/projects/{project['id']}/site-folders", json={"name": "Обзоры"}
    ).json()
    folders = tool(client, publisher, "list_site_folders", project_id=project["id"])[
        "structuredContent"
    ]["result"]
    assert folders == [folder]
    first = tool(
        client, publisher, "publish_site", **args, folder_id=folder["id"], duration_days=60
    )["structuredContent"]
    assert first["durationDays"] == 60 and first["folderId"] == folder["id"]
    assert first["url"] == f"http://testserver/sites/{first['id']}/"
    assert first["owner"] == {
        "id": client.get("/api/auth/me").json()["user"]["id"],
        "name": "Владелец",
    }
    assert first["version"] == 1
    assert first["spa"]
    assert first["coverPath"] == "notemora-cover.png"
    scope = {"project_id": project["id"], "site_id": first["id"]}
    assert tool(client, reader, "move_site", **scope, folder_id=None)["isError"]
    moved = tool(client, publisher, "move_site", **scope, folder_id=None)["structuredContent"]
    assert moved["folderId"] is None and moved["version"] == 1
    assert (
        tool(client, publisher, "move_site", **scope, folder_id=folder["id"])["structuredContent"][
            "folderId"
        ]
        == folder["id"]
    )
    assert tool(client, outsider, "set_site_owner", **scope, owner_id=None)["isError"]
    unassigned = tool(client, publisher, "set_site_owner", **scope, owner_id=None)[
        "structuredContent"
    ]
    assert unassigned["owner"] is None and unassigned["creator"] == first["owner"]
    filtered = tool(
        client,
        reader,
        "list_sites",
        project_id=project["id"],
        search="владелец",
        access="private",
        owner_id="unassigned",
    )
    assert filtered["structuredContent"]["result"] == [unassigned]
    assert (
        tool(client, reader, "list_sites", project_id=project["id"], access="public")[
            "structuredContent"
        ]["result"]
        == []
    )
    assert (
        tool(client, publisher, "set_site_owner", **scope, owner_id=first["owner"]["id"])[
            "structuredContent"
        ]["owner"]
        == first["owner"]
    )
    assert tool(client, reader, "set_site_duration", **scope, duration_days=0)["isError"]
    changed = tool(client, publisher, "set_site_duration", **scope, duration_days=0)
    assert changed["structuredContent"]["expiresAt"] is None
    with Session(app.state.engine) as db:
        font = db.get(PublishedSiteFile, (first["id"], 1, "assets/font.woff2"))
        assert db.get(PublishedSiteFile, (first["id"], 1, "notemora-cover.png")).content == cover
        assert font and font.content == bytes(range(256))

    replaced = tool(client, publisher, "publish_site", **args, site_id=first["id"])
    assert replaced["structuredContent"]["version"] == 2
    assert replaced["structuredContent"]["durationDays"] == 0
    versions = tool(client, reader, "list_site_versions", **scope)["structuredContent"]["versions"]
    assert [v["version"] for v in versions] == [2, 1]
    assert versions[0]["expiresAt"] is None and versions[1]["expiresAt"]
    assert (
        tool(client, reader, "compare_site_versions", **scope, before=1, after=2)[
            "structuredContent"
        ]["unchanged"]
        == 3
    )
    assert tool(client, reader, "set_site_public", **scope, public=True)["isError"]
    assert tool(client, publisher, "set_site_public", **scope, public=True)["structuredContent"][
        "publicUrl"
    ]
    assert (
        tool(client, publisher, "set_site_public", **scope, public=False)["structuredContent"][
            "publicUrl"
        ]
        is None
    )
    assert (
        tool(client, reader, "list_my_work", project_id=project["id"])["structuredContent"]["items"]
        == []
    )
    assert tool(client, publisher, "list_my_work", project_id=project["id"])["isError"]
    assert tool(client, outsider, "list_site_versions", **scope)["isError"]
    assert replaced["structuredContent"]["url"] == first["url"]

    path = f"/api/v1/projects/{project['id']}/sites/{first['id']}/files"
    headers = {"Authorization": "Bearer " + publisher["secret"]}
    body = {"name": "Версия 2", "files": files}
    update = client.put(path, headers=headers, json=body)
    assert update.status_code == 200, update.text
    assert update.json()["version"] == 3
    assert update.json()["url"] == first["url"]

    failed = client.put(
        path,
        headers=headers,
        json=body | {"files": [{"path": "index.html", "content": "%%%?", "encoding": "base64"}]},
    )
    assert failed.status_code == 422
    assert client.get(path.removesuffix(f"/{first['id']}/files")).json()[0]["version"] == 3


def test_publish_files_requires_current_team_role(api, project):
    client, app = api
    email = "mcp-team@example.test"
    member, user_id = new_user(client, app, email)
    path = f"/api/projects/{project['id']}/members"
    assert client.post(path, json={"email": email, "role": "member"}).is_success
    other = issue(member, project, ["sites:publish"])
    args = {
        "project_id": project["id"],
        "name": "Проверка",
        "files": [{"path": "index.html", "content": "<title>Проверка</title>"}],
    }
    site = tool(client, other, "publish_site", **args)["structuredContent"]
    assert site["owner"]["id"] == user_id
    target = f"{path}/{user_id}"
    assert client.patch(target, json={"role": "guest"}).status_code == 200
    assert tool(client, other, "publish_site", **args)["isError"]
    assert (
        member.post(
            "/api/tokens",
            json={"name": "Проверка", "projectIds": [project["id"]], "scopes": ["sites:publish"]},
        ).status_code
        == 403
    )
    reader = issue(member, project, ["comments:read"])
    assert (
        tool(client, reader, "list_sites", project_id=project["id"])["structuredContent"]["result"][
            0
        ]["id"]
        == site["id"]
    )
    assert client.delete(target).status_code == 204
    assert tool(client, reader, "list_sites", project_id=project["id"])["isError"]


def test_rest_create_from_files_and_validate_the_bundle(api, project):
    client, _ = api
    publisher = issue(client, project, ["sites:publish"])
    prefix = f"/api/v1/projects/{project['id']}"
    headers = {"Authorization": "Bearer " + publisher["secret"]}
    index = {"path": "index.html", "content": "<title>Проверка</title>"}
    for path in [
        "index.html",
        "index.html/script.js",
        ".env",
        "/about.html",
        "__notemora/runtime.js",
    ]:
        result = client.post(
            prefix + "/sites/files",
            headers=headers,
            json={"name": "Сайт", "files": [index, {"path": path, "content": "test"}]},
        )
        assert result.status_code == 422, result.text
    assert client.get(prefix + "/sites").json() == []
    result = client.post(
        prefix + "/sites/files", headers=headers, json={"name": "Сайт", "files": [index]}
    )
    assert result.status_code == 201, result.text
    assert result.json()["id"] == client.get(prefix + "/sites").json()[0]["id"]
    assert client.post(prefix + "/site-uploads", headers=headers).status_code == 404


def test_all_projects_token_follows_membership_and_expires_within_one_year(api, project):
    from datetime import datetime, timedelta

    owner, app = api
    member, user_id = new_user(owner, app, "agent-member@example.test")
    selected = issue(owner, project, ["comments:read"])
    body = {
        "name": "Агент команды",
        "projectAccess": "all",
        "scopes": ["comments:read"],
        "expiresInDays": 365,
    }
    assert member.post("/api/tokens", json={**body, "expiresInDays": 366}).status_code == 422
    assert (
        member.post("/api/tokens", json={**body, "projectIds": [project["id"]]}).status_code == 422
    )
    issued = member.post("/api/tokens", json=body)
    assert issued.status_code == 201, issued.text
    token = issued.json()
    assert token["projectAccess"] == "all"
    assert token["projectIds"] == []
    assert datetime.fromisoformat(token["expiresAt"]) - datetime.fromisoformat(
        token["createdAt"]
    ) <= timedelta(days=365)

    def mcp_projects(credential):
        result = tool(owner, credential, "list_projects")
        assert not result.get("isError"), result
        return {row["id"] for row in result["structuredContent"]["result"]}

    assert mcp_projects(token) == set()
    future = owner.post("/api/projects", json={"name": "Новый проект"}).json()["id"]
    route = f"/api/projects/{future}/members"
    assert (
        owner.post(route, json={"email": "agent-member@example.test", "role": "member"}).status_code
        == 201
    )
    assert mcp_projects(token) == {future}
    assert mcp_projects(selected) == {project["id"]}
    assert owner.delete(f"{route}/{user_id}").status_code == 204
    assert mcp_projects(token) == set()


def test_agent_can_inspect_compare_and_comment(api, project):
    """Агент открывает страницу и обсуждает элемент только в разрешённой версии."""
    from uuid import uuid4

    client, _ = api
    owner = issue(
        client, project, ["sites:publish", "comments:read", "comments:write", "screenshots:read"]
    )
    reader = issue(client, project, ["comments:read"])
    other = client.post("/api/projects", json={"name": "Другой"}).json()
    outsider = issue(client, other, ["comments:read", "comments:write"])
    scope = {"project_id": project["id"]}
    for size in (20, 32):
        html = f'<html data-notemora-ready="false"><body><h1 data-review-id="hero" style="font-size:{size}px">Заголовок</h1><input value="never-read"><div data-review-private>never-read</div><script>setTimeout(()=>{{document.body.insertAdjacentHTML("beforeend",\'<button data-review-id="buy">Заказ</button>\');document.documentElement.dataset.notemoraReady="true"}},300)</script>'
        site = tool(
            client,
            owner,
            "publish_site",
            **scope,
            name="Пример",
            files=[{"path": "index.html", "content": html}],
        )["structuredContent"]
        scope["site_id"] = site["id"]
    scope["version"] = 2
    assert tool(client, outsider, "open_site", **scope)["isError"]
    assert tool(client, reader, "get_site_image", **scope)["isError"]
    assert tool(client, reader, "open_site", **scope, path="https://example.test/")["isError"]
    assert tool(client, reader, "get_visual_changes", **scope, before=2)["isError"]
    if not Path("packages/sdk/dist/review.js").is_file():
        import pytest

        pytest.skip("Для проверки браузера соберите SDK и установите Chromium")
    opened = tool(client, reader, "open_site", **scope)
    assert not opened.get("isError"), opened
    assert "never-read" not in str(opened)
    assert "id:buy" in str(opened)
    diff = tool(client, reader, "get_visual_changes", **scope, before=1)
    assert "Текст стал крупнее" in str(diff), diff
    scope["element_key"] = "id:hero"
    block = tool(client, reader, "select_site_element", **scope)
    assert "hero" in str(block)
    payload = dict(**scope, body="Проверить заголовок", request_id=str(uuid4()))
    assert tool(client, reader, "comment_site_element", **payload)["isError"]
    assert tool(client, outsider, "comment_site_element", **payload)["isError"]
    first = tool(client, owner, "comment_site_element", **payload)
    assert not first.get("isError"), first
    saved = first["structuredContent"]
    assert saved["anchor"]["key"] == "id:hero" and saved["context"]["build"] == "v2"
    assert (
        tool(client, owner, "comment_site_element", **payload)["structuredContent"]["id"]
        == saved["id"]
    )
    assert tool(client, reader, "select_site_element", **{**scope, "version": 55})["isError"]
    page_thread = tool(
        client,
        owner,
        "comment_site_element",
        **{**payload, "element_key": "html", "request_id": str(uuid4())},
    )
    assert page_thread["structuredContent"]["anchor"]["key"] == "html"
    screenshot = tool(client, owner, "get_site_image", **scope, width=390)
    assert screenshot["content"][0]["type"] == "image", str(screenshot)[:200]
    assert screenshot["content"][0]["data"].startswith("iVBOR")
    assert tool(client, owner, "comment_site_element", **{**payload, "element_key": "id:missing"})[
        "isError"
    ]
    assert (
        tool(client, reader, "get_thread", project_id=project["id"], thread_id=saved["id"])[
            "structuredContent"
        ]["id"]
        == saved["id"]
    )


def test_inspection_requires_current_access(api, project, monkeypatch):
    """Проверяет отзыв токена во время рендера даже в окружениях без Chromium."""
    client, _ = api
    owner = issue(client, project, ["sites:publish", "comments:read"])
    scope = {"project_id": project["id"]}
    site = tool(
        client,
        owner,
        "publish_site",
        **scope,
        name="Тест",
        files=[{"path": "index.html", "content": "<p>Пример</p>"}],
    )["structuredContent"]
    scope.update(site_id=site["id"], version=1)

    staged = []

    def revoke(pages, viewport, image):
        assert len(pages) == 1 and not image
        staged.append(Path(pages[0]["files"]["/index.html"]["file"]))
        assert staged[0].read_text() == "<p>Пример</p>"
        assert "data" not in pages[0]["files"]["/index.html"]
        assert client.delete("/api/tokens/" + owner["id"]).status_code == 204
        return {"blocks": []}

    monkeypatch.setattr("review_platform.inspection_routes.render", revoke)
    assert tool(client, owner, "open_site", **scope)["isError"]
    assert len(staged) == 1 and not staged[0].exists()
