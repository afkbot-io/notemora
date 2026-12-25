"""Права на просмотр публикации и связанные сеансы кабинета."""

from hmac import compare_digest

from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from .auth import (
    Principal,
    digest,
    project_role,
)
from .models import Credential, PublishedSite, User
from .sites import (
    active_publication,
    active_site,
)
from .time import utcnow


def view_cookie(view_id: str) -> str:
    return "__Host-notemora_view_" + view_id


def _active_parent(
    parent: Credential | None, user: User | None, user_id: str
) -> tuple[Credential, User]:
    """Связывает просмотр с действующей сессией того же активного пользователя."""
    if (
        parent is None
        or parent.kind != "session"
        or parent.user_id != user_id
        or parent.revoked
        or parent.expires_at <= utcnow()
        or user is None
        or not user.active
    ):
        raise HTTPException(401, "Вход в кабинет завершён")
    return parent, user


def sandbox_session(
    request: Request, db: Session, view_id: str
) -> tuple[PublishedSite, Credential, int]:
    """Загружает сессию просмотра, её родителя и пользователя за один запрос."""
    raw = request.cookies.get(view_cookie(view_id), "")
    parent_session = aliased(Credential)
    identity = (
        db.execute(
            select(Credential, parent_session, User)
            .outerjoin(parent_session, parent_session.id == Credential.parent_id)
            .outerjoin(User, User.id == Credential.user_id)
            .where(Credential.id == view_id)
        ).one_or_none()
        if raw
        else None
    )
    if identity is None:
        raise HTTPException(401, "Откройте ссылку из кабинета, чтобы продолжить просмотр")
    row, parent, user = identity
    if (
        row.kind not in {"sandbox", "preview"}
        or row.site_version is None
        or row.revoked
        or row.expires_at <= utcnow()
        or row.origin != request.app.state.settings.web_origin
        or not compare_digest(row.digest, digest(raw))
    ):
        raise HTTPException(401, "Откройте ссылку из кабинета, чтобы продолжить просмотр")
    site = active_site(db, row.site_id, row.site_version) if row.site_id else None
    if site is None:
        raise HTTPException(404, "Сайт удалён или срок публикации истёк")
    parent, user = _active_parent(parent, user, row.user_id)
    project_role(db, Principal(user, parent, True), site.project_id)
    return site, row, row.site_version


def view_access(request: Request, db: Session, view_id: str) -> tuple[PublishedSite, bool, int]:
    """Публичный адрес всегда открывает только текущие файлы без полномочий виджета."""
    if not request.cookies.get(view_cookie(view_id)):
        site = db.scalar(
            select(PublishedSite).where(
                PublishedSite.share_id == view_id, active_publication(utcnow())
            )
        )
        if site:
            return site, False, site.version
        raise HTTPException(401, "Ссылка недоступна")
    site, credential, version = sandbox_session(request, db, view_id)
    return site, credential.kind == "sandbox", version
