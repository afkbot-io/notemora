"""Публикация через API и доступ к приватному sandbox на хосте кабинета."""

import json
import mimetypes
from dataclasses import dataclass
from datetime import timedelta
from hmac import compare_digest
from html import escape
from pathlib import Path, PurePosixPath
from typing import Annotated
from urllib.parse import parse_qs, unquote, urlsplit, urlunsplit
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from pydantic import Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session, load_only
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from .auth import (
    Principal,
    authenticate,
    cabinet,
    db_session,
    digest,
    project_role,
    secret,
)
from .config import Settings
from .group_access import effective_role
from .models import Credential, PublishedSite, PublishedSiteFile, PublishedSiteVersion, User
from .schemas import ShortText, Wire
from .site_documents import (
    CONTENT_PREFIX,
    THREAD_PARAM,
    VIEW_PARAM,
    SandboxDocument,
    SandboxStyles,
    content_path,
    view_target,
)
from .site_folders import lock_catalog, project_catalog_access, publisher, site_folder
from .sites import (
    MAX_ARCHIVE,
    MAX_ENTRIES,
    MAX_SITES,
    SITE_PREFIX,
    SITE_TTL,
    PublishFile,
    active_site,
    cabinet_site_url,
    has_site_history,
    load_site_files,
    unpack_site,
)
from .time import utcnow

router = APIRouter(prefix="/api")
project_path = "/v1/projects/{project_id}/sites"
preview_router = APIRouter()
MIME_OVERRIDES = {
    ".html": "text/html",
    ".htm": "text/html",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".wasm": "application/wasm",
}


class SiteOpen(Wire):
    site_id: UUID
    target: str = Field(default="/", max_length=2048)
    version: int | None = Field(default=None, ge=1, le=2147483647)


class PublishSiteFiles(Wire):
    name: ShortText
    files: list[PublishFile] = Field(min_length=1, max_length=MAX_ENTRIES)
    spa: bool = False


class PublishSiteInFolder(PublishSiteFiles):
    folder_id: UUID | None = None


class SiteMetadata(Wire):
    folder_id: UUID | None = None
    owner_id: UUID | None = None


@dataclass
class SiteUpload:
    file: UploadFile
    name: str
    spa: bool
    folder_id: UUID | None


def upload_form(
    file: Annotated[UploadFile, File()],
    name: Annotated[str, Form(min_length=1, max_length=160)],
    spa: Annotated[bool, Form()] = False,
    folder_id: Annotated[UUID | None, Form(alias="folderId")] = None,
) -> SiteUpload:
    return SiteUpload(file, name, spa, folder_id)


def site_json(settings: Settings, site: PublishedSite, owner_name: str | None) -> dict:
    active = site.expires_at > utcnow()
    return {
        "id": site.id,
        "projectId": site.project_id,
        "folderId": site.folder_id,
        "owner": {"id": site.owner_id, "name": owner_name} if owner_name is not None else None,
        "name": site.name,
        "version": site.version,
        "spa": site.spa,
        "url": cabinet_site_url(settings, site.id) if active else None,
        "publishedAt": site.published_at,
        "expiresAt": site.expires_at,
    }


def sdk_source(settings: Settings, name: str) -> Path:
    dist = settings.web_dist
    source = dist / "sdk" / name
    return source if source.is_file() else dist.parent / "public" / "sdk" / name


@router.get(project_path)
def list_sites(
    project_id: UUID,
    request: Request,
    include_expired: bool = False,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    project_catalog_access(db, principal, str(project_id))
    now = utcnow()
    visible = PublishedSite.expires_at > now
    if include_expired:
        visible = or_(visible, has_site_history(now))
    rows = db.execute(
        select(PublishedSite, User.name)
        .outerjoin(User, User.id == PublishedSite.owner_id)
        .where(PublishedSite.project_id == str(project_id), visible)
        .order_by(PublishedSite.published_at.desc(), PublishedSite.id)
    )
    return [site_json(request.app.state.settings, site, name) for site, name in rows]


@router.post(project_path + "/files", status_code=201)
def publish_files(
    project_id: UUID,
    body: PublishSiteInFolder,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        load_site_files(body.files),
        body.name,
        body.spa,
        owner_id=principal.user.id,
        folder_id=body.folder_id,
    )


@router.put(project_path + "/{site_id}/files")
def replace_files(
    project_id: UUID,
    site_id: UUID,
    body: PublishSiteFiles,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        load_site_files(body.files),
        body.name,
        body.spa,
        str(site_id),
    )


@router.post(project_path, status_code=201)
def publish(
    project_id: UUID,
    request: Request,
    upload: SiteUpload = Depends(upload_form),
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        unpack_site(upload.file.file.read(MAX_ARCHIVE + 1)),
        upload.name,
        upload.spa,
        owner_id=principal.user.id,
        folder_id=upload.folder_id,
    )


@router.put(project_path + "/{site_id}")
def replace(
    project_id: UUID,
    site_id: UUID,
    request: Request,
    upload: SiteUpload = Depends(upload_form),
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    if upload.folder_id is not None:
        raise HTTPException(422, "Переместите сайт отдельно от обновления сборки")
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        unpack_site(upload.file.file.read(MAX_ARCHIVE + 1)),
        upload.name,
        upload.spa,
        str(site_id),
    )


def save_site(
    db: Session,
    settings: Settings,
    project_id: str,
    files: dict[str, bytes],
    name: str,
    spa: bool,
    site_id: str | None = None,
    *,
    owner_id: str | None = None,
    folder_id: UUID | None = None,
) -> dict:
    if settings.environment == "production" and not sdk_source(settings, "review.js").is_file():
        raise HTTPException(503, "Сборка виджета Notemora недоступна на сервере")
    if not name.strip() or any(ord(char) < 32 or ord(char) == 127 for char in name):
        raise HTTPException(422, "Укажите название сайта без управляющих символов")
    if site_id is None:
        lock_catalog(db, project_id)
        destination = site_folder(db, project_id, folder_id)
        count = db.scalar(
            select(func.count())
            .select_from(PublishedSite)
            .where(PublishedSite.project_id == project_id, PublishedSite.expires_at > utcnow())
        )
        if count >= MAX_SITES:
            raise HTTPException(409, "В проекте может быть до 10 активных сайтов")
        site = PublishedSite(
            project_id=project_id, version=1, owner_id=owner_id, folder_id=destination
        )
        db.add(site)
    else:
        site = db.scalar(
            select(PublishedSite)
            .where(PublishedSite.id == site_id, PublishedSite.project_id == project_id)
            .with_for_update()
        )
        if site is None or site.expires_at <= utcnow():
            raise HTTPException(404, "Активный сайт недоступен")
        site.version += 1
    site.name = name.strip()
    site.spa = spa
    site.published_at = utcnow()
    site.expires_at = site.published_at + SITE_TTL
    db.flush()
    db.add(
        PublishedSiteVersion(
            site_id=site.id, version=site.version, spa=spa, published_at=site.published_at
        )
    )
    db.flush()
    db.add_all(
        [
            PublishedSiteFile(site_id=site.id, version=site.version, path=path, content=content)
            for path, content in files.items()
        ]
    )
    result = serialize_site(db, settings, site)
    db.commit()
    return result


def serialize_site(db: Session, settings: Settings, site: PublishedSite) -> dict:
    name = db.scalar(select(User.name).where(User.id == site.owner_id)) if site.owner_id else None
    return site_json(settings, site, name)


@router.patch(project_path + "/{site_id}")
def edit_site_metadata(
    project_id: UUID,
    site_id: UUID,
    body: SiteMetadata,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    scope = str(project_id)
    publisher(db, principal, scope)
    lock_catalog(db, scope)
    site = db.scalar(
        select(PublishedSite)
        .where(PublishedSite.id == str(site_id), PublishedSite.project_id == scope)
        .with_for_update()
    )
    if site is None or site.expires_at <= utcnow():
        raise HTTPException(404, "Активный сайт недоступен")
    if "folder_id" in body.model_fields_set:
        site.folder_id = site_folder(db, scope, body.folder_id)
    if "owner_id" in body.model_fields_set:
        user = db.get(User, str(body.owner_id)) if body.owner_id else None
        if body.owner_id and (
            user is None
            or not user.active
            or (user.id != principal.user.id and effective_role(db, scope, user.id) is None)
        ):
            raise HTTPException(422, "Выберите активного участника проекта")
        site.owner_id = user.id if user else None
    result = serialize_site(db, request.app.state.settings, site)
    db.commit()
    return result


@router.delete(project_path + "/{site_id}", status_code=204)
def unpublish(
    project_id: UUID,
    site_id: UUID,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    site = db.scalar(
        select(PublishedSite)
        .where(PublishedSite.id == str(site_id), PublishedSite.project_id == str(project_id))
        .with_for_update()
    )
    if site is None:
        raise HTTPException(404, "Сайт недоступен")
    site.expires_at = min(site.expires_at, utcnow())
    db.execute(delete(PublishedSiteVersion).where(PublishedSiteVersion.site_id == site.id))
    db.commit()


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
    versions = list(
        db.scalars(
            select(PublishedSiteVersion)
            .where(
                PublishedSiteVersion.site_id == site.id,
                PublishedSiteVersion.published_at > now - SITE_TTL,
            )
            .order_by(PublishedSiteVersion.version.desc())
        )
    )
    if not versions:
        raise HTTPException(404, "Сборка сайта недоступна")
    latest = versions[0].version
    version = body.version or latest
    build = next((row for row in versions if row.version == version), None)
    if build is None:
        raise HTTPException(404, "Версия сайта недоступна")
    target_url = urlsplit(target)
    if body.version is not None and THREAD_PARAM not in parse_qs(target_url.query):
        document, directory = site_document(
            db, build, unquote(target_url.path).removeprefix("/"), metadata_only=True
        )
        if document is None and not directory:
            target = "/"
    raw = secret("rv_site_")
    row = Credential(
        digest=digest(raw),
        user_id=principal.user.id,
        kind="sandbox",
        site_id=site.id,
        site_version=version,
        project_ids=[site.project_id],
        parent_id=principal.credential.id,
        origin=settings.web_origin,
        expires_at=min(
            site.expires_at,
            build.published_at + SITE_TTL,
            principal.credential.expires_at,
            now + timedelta(hours=4),
        ),
    )
    db.add(row)
    db.flush()
    response = JSONResponse(
        {
            "url": view_target(settings.web_origin, target, row.id),
            "name": site.name,
            "version": version,
            "latestVersion": latest,
            "versions": [
                {"version": item.version, "publishedAt": item.published_at.isoformat()}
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


def view_cookie(view_id: str) -> str:
    return "__Host-notemora_view_" + view_id


def sandbox_session(
    request: Request, db: Session, view_id: str
) -> tuple[PublishedSite, Credential, int]:
    raw = request.cookies.get(view_cookie(view_id), "")
    row = db.get(Credential, view_id) if raw else None
    if (
        row is None
        or row.kind != "sandbox"
        or row.site_version is None
        or row.revoked
        or row.expires_at <= utcnow()
        or row.origin != request.app.state.settings.web_origin
        or not compare_digest(row.digest, digest(raw))
    ):
        raise HTTPException(401, "Откройте ссылку из кабинета, чтобы продолжить просмотр")
    site = active_site(db, row.site_id) if row.site_id else None
    if site is None:
        raise HTTPException(404, "Сайт удалён или срок публикации истёк")
    parent = db.get(Credential, row.parent_id) if row.parent_id else None
    user = db.get(User, row.user_id)
    if (
        parent is None
        or parent.kind != "session"
        or parent.user_id != row.user_id
        or parent.revoked
        or parent.expires_at <= utcnow()
        or user is None
        or not user.active
    ):
        raise HTTPException(401, "Вход в кабинет завершён")
    project_role(db, Principal(user, parent, True), site.project_id)
    return site, row, row.site_version


def sandbox_policy(origin: str, view_id: str, project_id: str) -> str:
    assets = origin + content_path(view_id)
    api = origin + f"/api/v1/projects/{project_id}/"
    return (
        "sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src 'none'; "
        f"script-src 'unsafe-inline' {assets}; style-src 'unsafe-inline' {assets}; "
        f"img-src data: blob: {assets}; font-src data: {assets}; media-src blob: {assets}; "
        f"connect-src {assets} {api} {origin}/api/auth/widget-session; "
        f"frame-src {origin}; frame-ancestors {origin}; base-uri {assets}; "
        f"form-action {origin}; worker-src 'none'; object-src 'none'"
    )


def sandbox_styles(
    db: Session, site_id: str, version: int, origin: str, view_id: str
) -> SandboxStyles:
    def read_font(path: str) -> bytes | None:
        font = db.get(PublishedSiteFile, (site_id, version, path))
        return font.content if font is not None else None

    return SandboxStyles(origin, content_path(view_id), read_font)


def site_document(
    db: Session, build: PublishedSiteVersion, path: str, *, metadata_only: bool = False
) -> tuple[PublishedSiteFile | None, bool]:
    key = (build.site_id, build.version)
    options = (load_only(PublishedSiteFile.path),) if metadata_only else ()

    def find(name: str) -> PublishedSiteFile | None:
        return db.get(PublishedSiteFile, (*key, name), options=options)

    if not path or path.endswith("/"):
        file = find((path.rstrip("/") + "/" if path else "") + "index.html")
    else:
        file = find(path)
        if file is None:
            index_exists = db.scalar(
                select(PublishedSiteFile.path).where(
                    PublishedSiteFile.site_id == build.site_id,
                    PublishedSiteFile.version == build.version,
                    PublishedSiteFile.path == path + "/index.html",
                )
            )
            if index_exists:
                return None, True
            if not PurePosixPath(path).suffix:
                file = find(path + ".html")
    if file is None and build.spa and not PurePosixPath(path).suffix:
        file = find("index.html")
    if file and PurePosixPath(file.path).suffix.lower() not in {".html", ".htm"}:
        return None, False
    return file, False


@preview_router.post(CONTENT_PREFIX + "{view_id}/__notemora/widget")
def grant_widget(view_id: UUID, request: Request, db: Session = Depends(db_session)):
    if request.headers.get("Origin") != "null":
        raise HTTPException(403, "Сессия виджета доступна внутри sandbox")
    site, session, version = sandbox_session(request, db, str(view_id))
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
    site, _, version = sandbox_session(request, db, str(view_id))
    settings = request.app.state.settings
    prefix = content_path(str(view_id))
    if path == "__notemora/runtime.js":
        code = RUNTIME.replace(
            "__CONFIG_OBJECT__",
            json.dumps(
                {
                    "cabinet": settings.web_origin,
                    "prefix": prefix,
                    "param": VIEW_PARAM,
                    "threadParam": THREAD_PARAM,
                    "viewId": str(view_id),
                }
            ),
        )
        return Response(code, media_type="text/javascript")
    if path == "__notemora/widget.js":
        options = {
            "serviceUrl": settings.web_origin,
            "projectId": site.project_id,
            "surface": "site",
            "build": f"v{version}",
            "siteSessionPath": prefix + "__notemora/widget",
        }
        return Response(
            f'import {{ initReview }} from "{prefix}__notemora/sdk/review.js";\n'
            f"const widget = initReview({json.dumps(options)});\n"
            'window.addEventListener("notemora:route", () => widget.refreshContext());',
            media_type="text/javascript",
        )
    if path.startswith("__notemora/sdk/"):
        name = path.removeprefix("__notemora/sdk/")
        if name.endswith(".js") and name == PurePosixPath(name).name and "\\" not in name:
            source = sdk_source(settings, name)
            if source.is_file():
                return FileResponse(source, media_type="text/javascript")
    if path.split("/", 1)[0].casefold() == SITE_PREFIX[1:]:
        raise HTTPException(404, "Файл недоступен")
    file = db.get(PublishedSiteFile, (site.id, version, path))
    suffix = PurePosixPath(path).suffix.lower()
    if file is None or suffix in {".html", ".htm"}:
        raise HTTPException(404, "Файл недоступен")
    media_type = MIME_OVERRIDES.get(suffix) or mimetypes.guess_type(path)[0]
    content = file.content
    if suffix == ".css":
        styles = sandbox_styles(db, site.id, version, settings.web_origin, str(view_id))
        content = styles.rewrite(content.decode("utf-8", errors="replace"), path).encode()
    return Response(content, media_type=media_type or "application/octet-stream")


@preview_router.get("/{path:path}")
def sandbox_page(path: str, request: Request, db: Session = Depends(db_session)):
    view_id = request.scope.get("notemora_view_id")
    if view_id is None:
        raise HTTPException(404, "Сайт недоступен")
    site, _, version = sandbox_session(request, db, view_id)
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
    styles = sandbox_styles(db, site.id, version, settings.web_origin, view_id)
    page = SandboxDocument(settings.web_origin, view_id, target, file.path, styles).render(
        file.content
    )
    return HTMLResponse(
        page,
        headers={
            "Content-Security-Policy": sandbox_policy(settings.web_origin, view_id, site.project_id)
        },
    )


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


RUNTIME = r"""(() => {
  const { cabinet, prefix, param, threadParam, viewId } = __CONFIG_OBJECT__;
  const fetchNative = window.fetch.bind(window);
  const current = () => new URL(location.href);
  const withView = url => { url.searchParams.set(param, viewId); return url.href; };
  const notify = () => {
    const url = current();
    url.search = url.search.slice(1).split("&").filter(part => {
      const key = new URLSearchParams(part).keys().next().value;
      return key !== param && key !== threadParam;
    }).join("&");
    if (parent !== window) parent.postMessage({type: "notemora:site-route", path: url.pathname + url.search + url.hash}, cabinet);
    dispatchEvent(new Event("notemora:route"));
  };
  const getAsset = (value) => {
    const url = new URL(value, document.baseURI);
    if (url.origin !== cabinet || url.pathname.startsWith(prefix)) return url.href;
    return cabinet + prefix + url.pathname.slice(1) + url.search + url.hash;
  };
  for (const [type, field] of [[HTMLLinkElement, "href"], [HTMLImageElement,"src"], [HTMLScriptElement,"src"]]) {
    const property = Object.getOwnPropertyDescriptor(type.prototype, field);
    Object.defineProperty(type.prototype, field, {...property, set(value) {
      const asset = getAsset(value);
      if (asset.startsWith(cabinet + prefix)) this.crossOrigin = "use-credentials";
      property.set.call(this, asset);
    }});
  }
  window.fetch = (input, init) => {
    const supplied = input instanceof Request ? input.url : input;
    const url = new URL(supplied, document.baseURI);
    if (url.origin !== cabinet || url.pathname.startsWith("/api/")) return fetchNative(input, init);
    const asset = getAsset(url.href);
    return fetchNative(input instanceof Request ? new Request(asset, input) : asset, {...init, credentials: "include"});
  };
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name].bind(history);
    history[name] = (state, title, target) => {
      if (target === undefined || target === null) return original(state, title, target);
      const url = new URL(target, current());
      if (url.origin !== cabinet) return original(state, title, target);
      let href = withView(url);
      try { original(state, title, href); }
      catch (error) {
        if (error.name !== "SecurityError") throw error;
        if (href !== location.href) location[name === "replaceState" ? "replace" : "assign"](href);
        return;
      }
      notify();
    };
  }
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link || link.target || link.hasAttribute("download")) return;
    const raw = link.getAttribute("href");
    if (!raw) return;
    const url = new URL(raw, current());
    if (url.origin !== cabinet || url.pathname.startsWith(prefix)) return;
    event.preventDefault();
    location.assign(withView(url));
  });
  addEventListener("popstate", notify);
  addEventListener("hashchange", notify);
  document.addEventListener("DOMContentLoaded", notify, {once: true});
})();"""
