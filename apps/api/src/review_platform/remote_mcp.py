"""Удалённый MCP с проверкой персонального токена на каждом запросе."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import HTTPException
from mcp.server.fastmcp import FastMCP
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.server.transport_security import TransportSecuritySettings
from pydantic import Field
from review_mcp import server as tools
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from .auth import authenticate
from .config import Settings
from .site_quotas import MAX_JSON_FILES
from .sites import MAX_FILES_BODY, PublishFile


def allowed_origins(settings: Settings) -> list[str]:
    return [settings.web_origin, "https://claude.ai"]


@asynccontextmanager
async def remote_mcp_lifespan(settings: Settings) -> AsyncIterator[StreamableHTTPSessionManager]:
    """Регистрирует те же инструменты над API и прямую публикацию файлов."""
    hosts = [urlsplit(settings.web_origin).netloc]
    if settings.environment != "production":
        hosts += ["127.0.0.1:*", "localhost:*", "[::1]:*"]
    server = FastMCP(
        "Notemora",
        stateless_http=True,
        json_response=True,
        max_request_body_size=MAX_FILES_BODY,
        transport_security=TransportSecuritySettings(
            allowed_hosts=hosts,
            allowed_origins=allowed_origins(settings),
        ),
    )
    for tool in (
        tools.list_projects,
        tools.list_threads,
        tools.get_thread,
        tools.get_screenshot,
        tools.add_reply,
        tools.set_comment_status,
        tools.list_sites,
        tools.set_site_public,
        tools.set_site_owner,
        tools.move_site,
        tools.open_site,
        tools.select_site_element,
        tools.get_visual_changes,
        tools.get_site_image,
        tools.comment_site_element,
        tools.compare_site_versions,
        tools.list_my_work,
        tools.list_site_folders,
        tools.list_site_versions,
        tools.get_site_quotas,
        tools.set_site_duration,
        tools.unpublish_site,
    ):
        server.add_tool(tool)

    @server.tool()
    async def publish_site(
        project_id: str,
        name: str,
        files: Annotated[list[PublishFile], Field(min_length=1, max_length=MAX_JSON_FILES)],
        site_id: str | None = None,
        spa: bool = False,
        duration_days: tools.DurationDays | None = None,
        folder_id: str | None = None,
    ) -> tools.SiteResult:
        """Публикует файлы статической сборки.

        Нужен токен sites:publish члена команды или администратора проекта.

        Передайте files с относительными путями, index.html в корне и содержимым.
        Для текста используйте encoding=utf8 (по умолчанию), для двоичных файлов —
        encoding=base64. До 512 файлов, до 8 МиБ суммарно после декодирования. Учтите get_site_quotas.
        Для обложки положите notemora-cover.webp, .png, .jpg или .jpeg рядом с index.html.
        Фото страницы храните, например, в assets/photo.jpg и ссылайтесь на него из HTML.
        coverPath в ответе показывает выбранный файл. При замене отправьте сборку целиком.
        Владелец нового сайта определяется по персональному токену и возвращается в owner.
        site_id обновляет сайт без смены ссылки и владельца. spa включает клиентские маршруты.
        duration_days от 1 до 3650, 0 — бессрочно. По умолчанию 30, при замене сохраняется. folder_id только при создании.
        """
        endpoint = tools.site_endpoint(project_id, site_id)
        return (
            await tools.request(
                endpoint + "/files",
                "PUT" if site_id else "POST",
                {
                    "name": name,
                    "spa": spa,
                    "files": [file.model_dump() for file in files],
                    **({"durationDays": duration_days} if duration_days is not None else {}),
                    **({"folderId": str(UUID(folder_id))} if folder_id else {}),
                },
            )
        ).json()

    server.streamable_http_app()
    async with server.session_manager.run():
        yield server.session_manager


def validate_token(request: Request) -> None:
    if not request.headers.get("authorization", "").startswith("Bearer "):
        raise HTTPException(401, "Укажите персональный токен Notemora")
    with Session(request.app.state.engine) as db:
        principal = authenticate(request, db)
        if principal.credential.kind != "pat":
            raise HTTPException(401, "Требуется персональный токен Notemora")


class RemoteMcp:
    """Принимает только PAT. Внутренние запросы используют обычные маршруты и проверки API."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        request = Request(scope)
        origin = request.headers.get("origin")
        if origin is not None and origin not in allowed_origins(request.app.state.settings):
            await JSONResponse({"detail": "Origin не разрешён для MCP"}, status_code=403)(
                scope, receive, send
            )
            return
        manager = scope.get("state", {}).get("mcp_manager")
        if manager is None:
            await JSONResponse({"detail": "Удалённый MCP недоступен"}, status_code=503)(
                scope, receive, send
            )
            return
        try:
            await run_in_threadpool(validate_token, request)
        except HTTPException as error:
            headers = {"WWW-Authenticate": "Bearer"} if error.status_code == 401 else {}
            await JSONResponse(
                {"detail": error.detail}, status_code=error.status_code, headers=headers
            )(scope, receive, send)
            return

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=request.app),
            base_url="http://notemora.internal",
            headers={"Authorization": request.headers["authorization"]},
        ) as api:
            token = tools.internal_api.set(api)
            try:
                await manager.handle_request(scope, receive, send)
            finally:
                tools.internal_api.reset(token)
