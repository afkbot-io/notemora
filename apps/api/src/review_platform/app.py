"""Фабрика API; миграции схемы выполняются отдельной командой."""

import asyncio
import logging
import re
from contextlib import asynccontextmanager, suppress
from html import escape

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.routing import Route
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

from . import (
    auth_routes,
    group_routes,
    inspection_routes,
    keycloak_routes,
    notification_routes,
    project_routes,
    quota_routes,
    review_routes,
    site_folders,
    site_review_routes,
    site_routes,
    site_sandbox,
)
from .config import Settings
from .models import ProjectOrigin
from .remote_mcp import RemoteMcp, remote_mcp_lifespan
from .reviews import purge_expired
from .sites import MAX_ARCHIVE, MAX_FILES_BODY, sandbox_review_path
from .storage import MAX_UPLOAD, Storage

LOGGER = logging.getLogger(__name__)
CABINET_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; "
    "connect-src 'self'; font-src 'self'; frame-src 'self'; frame-ancestors 'none'; "
    "base-uri 'self'; form-action 'self'; object-src 'none'"
)


def request_limit(path: str, method: str) -> int:
    """Учитывает служебные поля multipart сверх допустимого размера файла."""
    limit = MAX_UPLOAD + 1024 * 1024 if path.endswith("/attachments") else 32 * 1024
    if method in {"POST", "PUT"} and path.startswith("/api/v1/projects/"):
        segments = path.split("/")
        if len(segments) in {7, 8} and segments[5] == "sites" and segments[-1] == "files":
            limit = MAX_FILES_BODY
        elif len(segments) in {6, 7} and segments[5] == "sites":
            limit = MAX_ARCHIVE + 64 * 1024
    if path == "/mcp" and method == "POST":
        limit = MAX_FILES_BODY

    return limit


class PlatformMiddleware:
    """Ограничивает тело и CORS. Origin проекта не даёт никаких прав сам по себе."""

    def __init__(self, app, engine, settings):
        self.app, self.engine, self.settings = app, engine, settings

    def origin_allowed(self, origin):
        if origin == self.settings.web_origin:
            return True
        with Session(self.engine) as db:
            return (
                db.scalar(
                    select(ProjectOrigin.origin).where(ProjectOrigin.origin == origin).limit(1)
                )
                is not None
            )

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        origin = headers.get(b"origin", b"").decode("latin1")
        path = scope["path"]
        if path == "/mcp":
            allowed = origin == self.settings.web_origin
        elif origin == "null":
            allowed = sandbox_review_path(path)
        else:
            allowed = bool(origin) and await run_in_threadpool(self.origin_allowed, origin)
        if scope["method"] == "OPTIONS" and origin:
            response_headers = {"Vary": "Origin"}
            if allowed:
                response_headers.update(
                    {
                        "Access-Control-Allow-Origin": origin,
                        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
                        "Access-Control-Allow-Headers": "Authorization, Content-Type, X-CSRF-Token",
                        "Access-Control-Max-Age": "300",
                    }
                )
                if origin == self.settings.web_origin:
                    response_headers["Access-Control-Allow-Credentials"] = "true"
            return await JSONResponse(
                {}, status_code=200 if allowed else 403, headers=response_headers
            )(scope, receive, send)
        received = 0
        limit = request_limit(path, scope["method"])

        async def limited_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                raise BodyTooLarge
            return message

        async def secured_send(message):
            if message["type"] == "http.response.start":
                extra = [
                    (b"x-content-type-options", b"nosniff"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"x-frame-options", b"DENY"),
                    (b"origin-agent-cluster", b"?1"),
                ]
                if path == "/mcp" or path.startswith("/api/"):
                    extra.append((b"cache-control", b"private, no-store"))
                if allowed:
                    extra.extend(
                        [(b"access-control-allow-origin", origin.encode()), (b"vary", b"Origin")]
                    )
                    if origin == self.settings.web_origin:
                        extra.append((b"access-control-allow-credentials", b"true"))
                message["headers"] = message.get("headers", []) + extra
            await send(message)

        try:
            length = int(headers.get(b"content-length", b"0"))
        except ValueError:
            length = -1
        if length < 0:
            await JSONResponse({"detail": "Неверный Content-Length"}, status_code=400)(
                scope, receive, secured_send
            )
            return
        try:
            if length > limit:
                raise BodyTooLarge
            await self.app(scope, limited_receive, secured_send)
        except BodyTooLarge:
            await JSONResponse({"detail": "Запрос слишком большой"}, status_code=413)(
                scope, receive, secured_send
            )


class BodyTooLarge(HTTPException):
    def __init__(self):
        super().__init__(413, "Запрос слишком большой")


def create_app(settings: Settings | None = None) -> FastAPI:
    """Создаёт независимый engine. Таблицы применяются только Alembic/CLI, не startup."""
    settings = settings or Settings()
    engine = create_engine(settings.database_url, pool_pre_ping=True)
    storage = Storage(settings)

    async def cleanup_loop():
        while True:
            await asyncio.sleep(60)
            try:

                def cleanup():
                    with Session(engine) as db:
                        purge_expired(db, storage)

                await run_in_threadpool(cleanup)
            except Exception:
                LOGGER.exception("Очистка не завершена; повтор через минуту")

    @asynccontextmanager
    async def lifespan(app):
        try:
            async with remote_mcp_lifespan(settings) as manager:
                task = asyncio.create_task(cleanup_loop())
                try:
                    yield {"mcp_manager": manager}
                finally:
                    task.cancel()
                    with suppress(asyncio.CancelledError):
                        await task
        finally:
            engine.dispose()

    app = FastAPI(
        title="Notemora",
        version="0.1.0",
        lifespan=lifespan,
        docs_url=None if settings.environment == "production" else "/docs",
        redoc_url=None if settings.environment == "production" else "/redoc",
    )
    app.state.settings, app.state.engine, app.state.storage = settings, engine, storage

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, error):
        # Не отражаем пароль/токен и не сериализуем NaN из ошибочного input.
        return JSONResponse(
            {
                "detail": "Проверьте поля запроса",
                "fields": [{"path": item["loc"], "type": item["type"]} for item in error.errors()],
            },
            status_code=422,
        )

    app.add_middleware(PlatformMiddleware, engine=engine, settings=settings)
    app.add_middleware(site_sandbox.SiteSandboxMiddleware, engine=engine, settings=settings)
    app.include_router(auth_routes.router)
    app.include_router(keycloak_routes.router)

    app.include_router(project_routes.router)
    app.include_router(quota_routes.router)
    app.include_router(group_routes.router)
    app.include_router(review_routes.router)
    app.include_router(site_routes.router)
    app.include_router(inspection_routes.router)
    app.include_router(site_sandbox.router)
    app.include_router(site_folders.router)

    app.include_router(site_review_routes.router)
    app.include_router(notification_routes.router)
    app.router.routes.append(Route("/mcp", RemoteMcp(), methods=["GET", "POST", "DELETE"]))

    @app.get("/healthz")
    def health():
        return {"status": "ok"}

    @app.get("/version")
    def version():
        return {"service": "notemora", "commit": settings.commit_sha}

    @app.get("/readyz")
    def ready():
        try:
            with engine.connect() as connection:
                connection.execute(text("SELECT 1 FROM users LIMIT 1"))
        except Exception as error:
            raise HTTPException(503, "База данных недоступна") from error
        return {"status": "ok"}

    mount_cabinet(app, settings)
    return app


class CabinetAssets(StaticFiles):
    """Долгий кеш только для неизменяемых файлов сборки Vite с хешем."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code in {200, 304} and re.fullmatch(
            r"[\w.-]+-[a-zA-Z0-9_-]{8}\.(?:js|css)", path
        ):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def mount_cabinet(app: FastAPI, settings: Settings) -> None:
    """Регистрирует только доступные ресурсы собранного кабинета."""
    dist = settings.web_dist
    if (dist / "index.html").exists():
        origin = escape(settings.web_origin)
        index_html = (
            (dist / "index.html")
            .read_text(encoding="utf-8")
            .replace('property="og:url" content="/"', f'property="og:url" content="{origin}/"')
            .replace('name="twitter:image" content="/', f'name="twitter:image" content="{origin}/')
            .replace('property="og:image" content="/', f'property="og:image" content="{origin}/')
        )
        if (dist / "assets").exists():
            app.mount("/assets", CabinetAssets(directory=dist / "assets"))
        if (dist / "sdk").exists():
            app.mount("/sdk", StaticFiles(directory=dist / "sdk"))

        @app.api_route("/sw.js", methods=["GET", "HEAD"], include_in_schema=False)
        @app.api_route("/manifest.webmanifest", methods=["GET", "HEAD"], include_in_schema=False)
        @app.api_route("/favicon.svg", methods=["GET", "HEAD"], include_in_schema=False)
        @app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
        @app.api_route("/apple-touch-icon.png", methods=["GET", "HEAD"], include_in_schema=False)
        @app.api_route("/social-card.png", methods=["GET", "HEAD"], include_in_schema=False)
        def branding_asset(request: Request):
            path = dist / request.url.path.removeprefix("/")
            if not path.is_file():
                raise HTTPException(404, "Файл недоступен")
            return FileResponse(path)

        @app.get("/agents.md", include_in_schema=False)
        @app.get("/skills/notemora/SKILL.md", include_in_schema=False)
        def agent_guide(request: Request):
            path = dist / request.url.path.removeprefix("/")
            if not path.is_file():
                raise HTTPException(404, "Инструкция недоступна")
            return FileResponse(path, media_type="text/plain")

        @app.get("/")
        @app.get("/activate")
        @app.get("/authorize")
        @app.get("/sites", include_in_schema=False)
        @app.get("/sites/{site_path:path}", include_in_schema=False)
        @app.get("/appearance", include_in_schema=False)
        @app.get("/my-work", include_in_schema=False)
        @app.get("/notifications", include_in_schema=False)
        @app.get("/projects", include_in_schema=False)
        @app.get("/people", include_in_schema=False)
        @app.get("/groups", include_in_schema=False)
        @app.get("/accounts", include_in_schema=False)
        @app.get("/tokens", include_in_schema=False)
        def index():
            return HTMLResponse(
                index_html,
                headers={
                    "Cache-Control": "private, no-store",
                    "Content-Security-Policy": CABINET_CSP,
                },
            )
