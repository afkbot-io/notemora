"""Удалённый MCP с проверкой персонального токена на каждом запросе."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import HTTPException
from mcp.server.fastmcp import FastMCP
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.server.transport_security import TransportSecuritySettings
from review_mcp import server as tools
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from .auth import authenticate
from .config import Settings


def allowed_origins(settings: Settings) -> list[str]:
    return [settings.web_origin, "https://claude.ai"]


@asynccontextmanager
async def remote_mcp_lifespan(settings: Settings) -> AsyncIterator[StreamableHTTPSessionManager]:
    """Регистрирует те же инструменты над API и специальную публикацию из загруженного ZIP."""
    hosts = [urlsplit(settings.web_origin).netloc]
    if settings.environment != "production":
        hosts += ["127.0.0.1:*", "localhost:*", "[::1]:*"]
    server = FastMCP(
        "Notemora",
        stateless_http=True,
        json_response=True,
        max_request_body_size=32 * 1024,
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
        tools.unpublish_site,
    ):
        server.add_tool(tool)

    @server.tool()
    async def publish_site(
        project_id: str, name: str, upload_id: str, site_id: str | None = None, spa: bool = False
    ) -> tools.SiteResult:
        """Публикует загруженный ZIP по upload_id. Нужен sites:publish владельца проекта.

        Загрузите ZIP в кабинете «Сайты» → «Загрузить ZIP для MCP» или POST
        /api/v1/projects/{project_id}/site-uploads. Загрузка действует 30 минут,
        используется один раз и доступна аккаунту, загрузившему её.
        Передайте site_id для обновления по прежней ссылке. Включите spa для
        клиентских маршрутов. Сайт видят участники проекта в течение 30 дней.
        """
        body = {"name": name, "spa": spa, "siteId": str(UUID(site_id)) if site_id else None}
        return (
            await tools.request(
                f"/api/v1/projects/{UUID(project_id)}/site-uploads/{UUID(upload_id)}/publish",
                "POST",
                body,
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
