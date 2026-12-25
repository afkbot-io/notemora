"""Изолированная выдача HTML, ресурсов и сеансов просмотра сайта."""

from datetime import datetime, timedelta
from hmac import compare_digest
from html import escape
from urllib.parse import parse_qs, unquote, urlsplit, urlunsplit
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from .auth import (
    Principal,
    cabinet,
    db_session,
    digest,
    project_role,
    secret,
)
from .config import Settings
from .models import Credential, PublishedSite, PublishedSiteVersion, User
from .schemas import Wire
from .site_assets import asset_response, document_response, site_document
from .site_documents import (
    CONTENT_PREFIX,
    THREAD_PARAM,
    VIEW_PARAM,
    content_path,
    view_target,
)
from .site_sessions import sandbox_session, view_access, view_cookie
from .site_versions import available_versions, version_deadline
from .sites import (
    SITE_PREFIX,
    active_site,
)
from .time import utcnow

router = APIRouter(prefix="/api")
preview_router = APIRouter()


class SiteOpen(Wire):
    preview: bool = False
    site_id: UUID
    target: str = Field(default="/", max_length=2048)
    version: int | None = Field(default=None, ge=1, le=2147483647)


def safe_target(path: str) -> str:
    decoded_path = unquote(path.split("?", 1)[0].split("#", 1)[0])
    if (
        not path.startswith("/")
        or decoded_path.startswith("//")
        or "\\" in decoded_path
        or any(ord(char) < 32 or ord(char) == 127 for char in path + decoded_path)
        or any(
            segment.casefold() in {".", "..", SITE_PREFIX[1:]}
            for segment in decoded_path.split("/")
        )
    ):
        raise HTTPException(400, "Адрес страницы недействителен")
    return path


def _reuse_preview(
    db: Session,
    request: Request,
    principal: Principal,
    site: PublishedSite,
    version: int,
    now: datetime,
) -> str | None:
    """Повторно использует только непросроченную cookie этой версии и родительской сессии."""
    previous = db.scalar(
        select(Credential)
        .where(
            Credential.parent_id == principal.credential.id,
            Credential.user_id == principal.user.id,
            Credential.kind == "preview",
            Credential.site_id == site.id,
            Credential.site_version == version,
            Credential.origin == request.app.state.settings.web_origin,
            Credential.revoked.is_(False),
            Credential.expires_at > now + timedelta(minutes=1),
        )
        .order_by(Credential.expires_at.desc())
        .limit(1)
    )
    if previous:
        cookie = request.cookies.get(view_cookie(previous.id))
        if cookie and compare_digest(previous.digest, digest(cookie)):
            return previous.id
    return None


def _version_target(db: Session, build: PublishedSiteVersion, target: str) -> str:
    """Сохраняет переход к обсуждению, а для отсутствующей страницы открывает корень версии."""
    target_url = urlsplit(target)
    if target != "/" and THREAD_PARAM not in parse_qs(target_url.query):
        document, directory = site_document(
            db, build, unquote(target_url.path).removeprefix("/"), metadata_only=True
        )
        if document is None and not directory:
            return "/"

    return target


@router.post("/site-access/sandbox")
def open_sandbox(
    body: SiteOpen,
    request: Request,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    settings = request.app.state.settings
    site = active_site(db, str(body.site_id))
    if site is None:
        raise HTTPException(404, "Сайт удалён или срок публикации истёк")
    project_role(db, principal, site.project_id)
    target = safe_target(body.target)
    now = utcnow()
    versions = available_versions(
        db, site, now, versions=(body.version or site.version,) if body.preview else ()
    )
    if not versions:
        raise HTTPException(404, "Сборка сайта недоступна")
    latest = versions[0].version
    version = body.version or latest
    build = next((row for row in versions if row.version == version), None)
    if build is None:
        raise HTTPException(404, "Версия сайта недоступна")
    if body.version is not None:
        target = _version_target(db, build, target)

    def preview_result(identifier: str):
        """Выдаёт обложку в рамках сессии именно этой сборки."""
        result = {"url": view_target(settings.web_origin, target, identifier)}
        if version == site.version and site.cover_path:
            result["coverUrl"] = settings.web_origin + content_path(identifier) + site.cover_path
        return result

    if body.preview:
        # При возврате в каталог не создаём новую cookie для каждой карточки.
        previous = _reuse_preview(db, request, principal, site, version, now)
        if previous:
            return JSONResponse(preview_result(previous))
    raw = secret("rv_site_")
    row = Credential(
        digest=digest(raw),
        user_id=principal.user.id,
        kind="preview" if body.preview else "sandbox",
        site_id=site.id,
        site_version=version,
        project_ids=[site.project_id],
        parent_id=principal.credential.id,
        origin=settings.web_origin,
        expires_at=min(
            version_deadline(site, build) or principal.credential.expires_at,
            principal.credential.expires_at,
            now + (timedelta(minutes=15) if body.preview else timedelta(hours=4)),
        ),
    )
    db.add(row)
    db.flush()
    response = JSONResponse(
        preview_result(row.id)
        if body.preview
        else {
            "url": view_target(settings.web_origin, target, row.id),
            "name": site.name,
            "version": version,
            "projectId": site.project_id,
            "latestVersion": latest,
            "target": target,
            "versions": [
                {
                    "version": item.version,
                    "publishedAt": item.published_at.isoformat(),
                    **({"releaseTag": item.release_tag} if item.release_tag else {}),
                }
                for item in versions
            ],
        }
    )
    response.set_cookie(
        view_cookie(row.id),
        raw,
        max_age=int((row.expires_at - now).total_seconds()),
        path="/",
        secure=True,
        httponly=True,
        samesite="none",
    )
    db.commit()
    return response


@preview_router.post(CONTENT_PREFIX + "{view_id}/__notemora/widget")
def grant_widget(view_id: UUID, request: Request, db: Session = Depends(db_session)):
    if request.headers.get("Origin") != "null":
        raise HTTPException(403, "Сессия виджета доступна внутри sandbox")
    site, session, version = sandbox_session(request, db, str(view_id))
    if session.kind != "sandbox":
        raise HTTPException(403, "Предпросмотр без виджета")
    principal = db.get(User, session.user_id)
    raw = secret("rv_widget_")
    row = Credential(
        digest=digest(raw),
        user_id=session.user_id,
        kind="widget",
        site_id=site.id,
        site_version=version,
        parent_id=session.parent_id,
        origin=session.origin,
        project_ids=[site.project_id],
        scopes=["comments:read", "comments:write", "screenshots:read"],
        expires_at=min(session.expires_at, utcnow() + timedelta(minutes=15)),
    )
    db.add(row)
    db.flush()
    result = {
        "accessToken": raw,
        "expiresAt": row.expires_at,
        "user": {"id": principal.id, "name": principal.name},
    }
    db.commit()
    return result


@preview_router.get(CONTENT_PREFIX + "{view_id}/{path:path}")
def sandbox_asset(view_id: UUID, path: str, request: Request, db: Session = Depends(db_session)):
    site, widget, version = view_access(request, db, str(view_id))
    settings = request.app.state.settings
    return asset_response(db, settings, site, version, str(view_id), path, widget)


@preview_router.get("/{path:path}")
def sandbox_page(path: str, request: Request, db: Session = Depends(db_session)):
    view_id = request.scope.get("notemora_view_id")
    if view_id is None:
        raise HTTPException(404, "Сайт недоступен")
    site, widget, version = view_access(request, db, view_id)
    build = db.get(PublishedSiteVersion, (site.id, version))
    if build is None:
        raise HTTPException(404, "Версия сайта недоступна")
    settings = request.app.state.settings
    target = safe_target(request.url.path + (f"?{request.url.query}" if request.url.query else ""))
    file, directory = site_document(db, build, path)
    if directory:
        parts = urlsplit(target)
        resolved = urlunsplit(("", "", parts.path.rstrip("/") + "/", parts.query, ""))
        return RedirectResponse(view_target(settings.web_origin, resolved, view_id))
    if file is None:
        raise HTTPException(404, "Страница не найдена в опубликованной сборке")
    return document_response(db, settings, site, version, view_id, target, file, widget)


async def preview_error(request: Request, error: HTTPException) -> Response:
    if request.method == "GET" and "text/html" in request.headers.get("Accept", ""):
        detail = escape(str(error.detail))
        return HTMLResponse(
            '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Notemora</title>'
            f"<h1>Страница недоступна</h1><p>{detail}</p>",
            status_code=error.status_code,
        )
    return JSONResponse({"detail": error.detail}, status_code=error.status_code)


class SiteSandboxMiddleware:
    """Выбирает отдельный роутер, у которого нет маршрутов и cookie кабинета."""

    def __init__(self, app: ASGIApp, engine, settings: Settings):
        self.app, self.settings = app, settings
        self.preview = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
        self.preview.state.engine = engine
        self.preview.state.settings = settings
        self.preview.include_router(preview_router)
        self.preview.add_exception_handler(HTTPException, preview_error)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        raw_query = scope["query_string"]
        content = scope["path"].startswith(CONTENT_PREFIX)
        params = (
            parse_qs(raw_query.decode("latin1"), keep_blank_values=True)
            if VIEW_PARAM.encode() in raw_query
            else {}
        )
        ids = params.get(VIEW_PARAM)
        if not content and ids is None:
            await self.app(scope, receive, send)
            return
        view_id = None
        if ids and len(ids) == 1:
            try:
                view_id = str(UUID(ids[0]))
            except ValueError:
                pass
        origin = dict(scope["headers"]).get(b"origin")

        async def secured_send(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers += [
                    (b"cache-control", b"private, no-store"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"x-content-type-options", b"nosniff"),
                    (b"vary", b"Origin"),
                ]
                if not any(key == b"content-security-policy" for key, _ in headers):
                    headers.append(
                        (
                            b"content-security-policy",
                            (
                                "sandbox; default-src 'none'; frame-ancestors "
                                + self.settings.web_origin
                            ).encode(),
                        )
                    )
                if content and origin == b"null":
                    headers += [
                        (b"access-control-allow-origin", b"null"),
                        (b"access-control-allow-credentials", b"true"),
                    ]
                message["headers"] = headers
            await send(message)

        await self.preview({**scope, "notemora_view_id": view_id}, receive, secured_send)
