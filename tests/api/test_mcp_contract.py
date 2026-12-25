"""Проверки параметров автономного клиента без сети и серверных токенов."""

import asyncio
import json
from uuid import uuid4

import httpx
import pytest
from pydantic import TypeAdapter
from review_mcp import server
from review_platform.site_routes import Duration
from review_platform.sites import MAX_ARCHIVE


def test_limits_match_api():
    """Самостоятельный скрипт MCP должен принимать те же сроки и объём ZIP, что и API."""
    assert server.MAX_ARCHIVE == MAX_ARCHIVE
    limits = TypeAdapter(server.DurationDays).json_schema()
    api = Duration.model_json_schema()["properties"]["durationDays"]["anyOf"][0]
    for key in ("minimum", "maximum", "type"):
        assert limits[key] == api[key]


@pytest.mark.parametrize(
    "base", ["http://example.test", "https:///missing-host", "https://example.test?test=1"]
)
def test_local_api_rejects_invalid_origin(monkeypatch, base):
    monkeypatch.setenv("REVIEW_SERVICE_URL", base)
    monkeypatch.delenv("REVIEW_TOKEN", raising=False)
    with pytest.raises(ValueError, match="HTTPS"):
        server.local_api(False)


def test_metadata_operations_send_one_field_and_keep_null_and_zero():
    """Снятие назначения, возврат в корень и бессрочная публикация различимы."""
    project, site = str(uuid4()), str(uuid4())
    calls = []

    def respond(req: httpx.Request) -> httpx.Response:
        assert req.method == "PATCH"
        assert req.url.path == f"/api/v1/projects/{project}/sites/{site}"
        calls.append(json.loads(req.content))
        return httpx.Response(200, json={})

    async def run():
        async with httpx.AsyncClient(
            base_url="https://testserver", transport=httpx.MockTransport(respond)
        ) as client:
            token = server.internal_api.set(client)
            try:
                await server.set_site_duration(project, site, 0)
                await server.set_site_owner(project, site, None)
                await server.move_site(project, site, None)
                await server.set_site_public(project, site, False)
            finally:
                server.internal_api.reset(token)

    asyncio.run(run())
    assert calls == [{"durationDays": 0}, {"ownerId": None}, {"folderId": None}, {"public": False}]


@pytest.mark.parametrize("status,expected", [(422, "Ошибка формы"), (503, "HTTP 503")])
def test_mcp_error_messages(status, expected):
    """Ошибки валидации видны, внутренняя диагностика сервера скрыта."""

    def respond(req: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"detail": "Ошибка формы"})

    async def run():
        async with httpx.AsyncClient(
            base_url="https://testserver", transport=httpx.MockTransport(respond)
        ) as client:
            token = server.internal_api.set(client)
            try:
                with pytest.raises(ValueError, match=expected) as failure:
                    await server.list_projects()
                if status >= 500:
                    assert "Ошибка формы" not in str(failure.value)
            finally:
                server.internal_api.reset(token)

    asyncio.run(run())


@pytest.mark.parametrize("failure", [httpx.ReadTimeout, httpx.ConnectError])
def test_mcp_transport_failures_are_not_retried(failure):
    """Ошибка транспорта не повторяет запись автоматически и не раскрывает адрес."""
    calls = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request.method)
        raise failure("internal-diagnostic")

    async def run():
        async with httpx.AsyncClient(
            base_url="https://testserver", transport=httpx.MockTransport(respond)
        ) as client:
            token = server.internal_api.set(client)
            try:
                with pytest.raises(ValueError) as error:
                    await server.set_site_duration(str(uuid4()), str(uuid4()), 0)
                assert "internal-diagnostic" not in str(error.value)
                assert "Notemora" in str(error.value)
            finally:
                server.internal_api.reset(token)

    asyncio.run(run())
    assert calls == ["PATCH"]
