"""Преобразование ресурсов уже авторизованной сборки без доступа к сессиям."""

import mimetypes
from pathlib import PurePosixPath

from fastapi import HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session, load_only
from starlette.responses import HTMLResponse

from .config import Settings
from .models import PublishedSite, PublishedSiteFile, PublishedSiteVersion
from .site_documents import SandboxDocument, SandboxStyles, content_path
from .site_runtime import runtime_response
from .sites import SITE_PREFIX

MIME_OVERRIDES = {
    ".html": "text/html",
    ".htm": "text/html",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".wasm": "application/wasm",
}


def sandbox_policy(origin: str, view_id: str, project_id: str, widget: bool) -> str:
    assets = origin + content_path(view_id)
    api = (
        f" {origin}/api/v1/projects/{project_id}/ {origin}/api/auth/widget-session"
        if widget
        else ""
    )
    grants = " allow-forms allow-popups allow-downloads" if widget else ""
    form_target = origin if widget else "'none'"
    return (
        f"sandbox allow-scripts{grants}; default-src 'none'; "
        f"script-src 'unsafe-inline' {assets}; style-src 'unsafe-inline' {assets}; "
        f"img-src data: blob: {assets}; font-src data: {assets}; media-src blob: {assets}; "
        f"connect-src {assets}{api}; "
        f"frame-src {origin}; frame-ancestors {origin}; base-uri {assets}; "
        f"form-action {form_target}; worker-src 'none'; object-src 'none'"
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


def asset_response(
    db: Session,
    settings: Settings,
    site: PublishedSite,
    version: int,
    view_id: str,
    path: str,
    widget: bool,
) -> Response:
    """Разделяет служебный код и загруженные файлы, не выдаёт HTML как ресурс."""
    if path.split("/", 1)[0].casefold() == SITE_PREFIX[1:]:
        return runtime_response(settings, site.project_id, version, view_id, path, widget)
    file = db.get(PublishedSiteFile, (site.id, version, path))
    suffix = PurePosixPath(path).suffix.lower()
    if file is None or suffix in {".html", ".htm"}:
        raise HTTPException(404, "Файл недоступен")
    media_type = MIME_OVERRIDES.get(suffix) or mimetypes.guess_type(path)[0]
    content = file.content
    if suffix == ".css":
        styles = sandbox_styles(db, site.id, version, settings.web_origin, view_id)
        content = styles.rewrite(content.decode("utf-8", errors="replace"), path).encode()
    return Response(content, media_type=media_type or "application/octet-stream")


def document_response(
    db: Session,
    settings: Settings,
    site: PublishedSite,
    version: int,
    view_id: str,
    target: str,
    file: PublishedSiteFile,
    widget: bool,
) -> HTMLResponse:
    """Ограничивает разрешения публичного документа и карточки без виджета."""
    styles = sandbox_styles(db, site.id, version, settings.web_origin, view_id)
    document = SandboxDocument(settings.web_origin, view_id, target, file.path, styles)
    document.widget = widget
    page = document.render(file.content)
    policy = sandbox_policy(settings.web_origin, view_id, site.project_id, widget)
    return HTMLResponse(
        page,
        headers={"Content-Security-Policy": policy, "X-Robots-Tag": "noindex, nofollow"},
    )
