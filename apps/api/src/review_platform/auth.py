"""Отдельные учётные записи, серверные сессии и ограниченные персональные токены."""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import timedelta

from fastapi import Depends, HTTPException, Request, Response
from pwdlib import PasswordHash
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from .group_access import effective_role
from .models import Credential, Invitation, Project, User
from .roles import can_manage_project
from .sites import active_site, sandbox_review_path
from .time import utcnow

PASSWORDS = PasswordHash.recommended()
DUMMY_HASH = PASSWORDS.hash("unusable-synthetic-password-for-timing")
TTL = timedelta(days=7)
SESSION_TTL = timedelta(days=14)


def digest(value: str) -> str:
    """Хеширует случайный bearer-секрет; исходное значение в БД не хранится."""
    return hashlib.sha256(value.encode()).hexdigest()


def secret(prefix: str) -> str:
    return prefix + secrets.token_urlsafe(32)


def db_session(request: Request):
    """Владеет Session запроса. Незавершённая запись откатывается при закрытии."""
    with Session(request.app.state.engine) as db:
        yield db


@dataclass
class Principal:
    user: User
    credential: Credential
    cookie: bool

    @property
    def limits_projects(self) -> bool:
        return not self.cookie and not (
            self.credential.kind == "pat" and self.credential.project_access == "all"
        )


def _session_identity(db: Session, raw: str, cookie: bool) -> tuple[User, Credential]:
    """Проверяет действительность учётной записи и способ входа одним запросом."""
    row = db.execute(
        select(Credential, User)
        .outerjoin(User, User.id == Credential.user_id)
        .where(Credential.digest == digest(raw))
    ).one_or_none()
    if row is None:
        raise HTTPException(401, "Доступ истёк или отозван")
    credential, user = row
    if credential.revoked or credential.expires_at <= utcnow():
        raise HTTPException(401, "Доступ истёк или отозван")
    if (cookie and credential.kind != "session") or credential.kind in {
        "site",
        "site-code",
        "frame-code",
        "sandbox",
        "preview",
    }:
        raise HTTPException(401, "Неверная сессия")
    if user is None or not user.active:
        raise HTTPException(401, "Аккаунт недоступен")
    return user, credential


def _check_widget_origin(request: Request, db: Session, credential: Credential) -> None:
    """Различает виджет на внешнем домене и изолированный просмотр опубликованной версии."""
    if credential.site_id is not None:
        site = active_site(db, credential.site_id, credential.site_version)
        if site is None or credential.origin != request.app.state.settings.web_origin:
            raise HTTPException(401, "Сайт недоступен")
    expected = "null" if credential.site_id is not None else credential.origin
    if request.headers.get("Origin") != expected:
        raise HTTPException(403, "Доступ выдан другому origin")


def _check_request_access(
    request: Request, db: Session, credential: Credential, cookie: bool
) -> None:
    """Проверяет источник, родительскую сессию, сайт и защиту записи через cookie."""
    if cookie and request.headers.get("Origin") not in {
        None,
        request.app.state.settings.web_origin,
    }:
        raise HTTPException(403, "Cookie-сессия предназначена для кабинета")
    if credential.parent_id:
        parent = db.get(Credential, credential.parent_id)
        if parent is None or parent.revoked or parent.expires_at <= utcnow():
            raise HTTPException(401, "Основная сессия завершена")
    if credential.kind == "widget":
        _check_widget_origin(request, db, credential)
    if request.headers.get("Origin") == "null" and (
        credential.kind != "widget"
        or credential.site_id is None
        or not sandbox_review_path(request.url.path)
    ):
        raise HTTPException(403, "В sandbox доступен только виджет этого сайта")
    if cookie and request.method not in {"GET", "HEAD", "OPTIONS"}:
        if request.headers.get(
            "Origin"
        ) != request.app.state.settings.web_origin or not hmac.compare_digest(
            request.headers.get("X-CSRF-Token", ""), credential.csrf
        ):
            raise HTTPException(403, "Проверка CSRF не пройдена")


def authenticate(request: Request, db: Session = Depends(db_session)) -> Principal:
    """Проверяет отзыв/TTL/аккаунт при каждом запросе; cookie-записи требуют CSRF."""
    header = request.headers.get("Authorization", "")
    cookie = not header
    raw = (
        request.cookies.get(request.app.state.settings.session_cookie_name, "")
        if cookie
        else header.removeprefix("Bearer ")
    )
    if not raw or (not cookie and not header.startswith("Bearer ")):
        raise HTTPException(401, "Войдите в сервис комментариев")
    user, credential = _session_identity(db, raw, cookie)
    _check_request_access(request, db, credential, cookie)
    if credential.last_used_at is None or credential.last_used_at < utcnow() - timedelta(minutes=1):
        credential.last_used_at = utcnow()
        db.commit()
    return Principal(user, credential, cookie)


def cabinet(principal: Principal = Depends(authenticate)) -> Principal:
    """Виджет и PAT не могут управлять аккаунтами или выпускать другие токены."""
    if not principal.cookie or principal.credential.kind != "session":
        raise HTTPException(403, "Откройте личный кабинет")
    return principal


def owner(principal: Principal = Depends(cabinet)) -> Principal:
    if not principal.user.owner:
        raise HTTPException(403, "Нужны права администратора")
    return principal


def require_scope(principal: Principal, scope: str) -> None:
    if not principal.cookie and scope not in principal.credential.scopes:
        raise HTTPException(403, "У токена нет нужного разрешения")


def project_role(db: Session, principal: Principal, project_id: str) -> str:
    """Проверяет и область токена, и актуальное членство. Чужие ID отвечают 404."""
    if principal.limits_projects and project_id not in principal.credential.project_ids:
        raise HTTPException(404, "Проект недоступен")
    if db.get(Project, project_id) is None:
        raise HTTPException(404, "Проект недоступен")
    if principal.user.owner:
        return "owner"
    role = effective_role(db, project_id, principal.user.id)
    if role is None:
        raise HTTPException(404, "Проект недоступен")
    return role


def require_project_team(role: str) -> None:
    if not can_manage_project(role):
        raise HTTPException(403, "Нужна роль члена команды или администратора проекта")


def create_invitation(db: Session, user: User) -> str:
    """Создаёт одноразовую активацию на сутки; сохранение транзакции у вызывающего."""
    raw = secret("rv_inv_")
    db.add(Invitation(digest=digest(raw), user_id=user.id, expires_at=utcnow() + timedelta(days=1)))
    return raw


def bootstrap_owner(engine: Engine, email: str, name: str) -> str:
    """Создаёт единственного первого владельца; возвращает одноразовый секрет активации."""
    with Session(engine) as db:
        # Один bootstrap на PostgreSQL, включая конкурентные команды.
        from sqlalchemy import text

        db.execute(text("SELECT pg_advisory_xact_lock(791748315)"))
        if db.scalar(select(User.id).where(User.owner)):
            raise ValueError("Первый владелец уже создан")
        user = User(email=email.strip().casefold(), name=name, owner=True)
        db.add(user)
        db.flush()
        raw = create_invitation(db, user)
        db.commit()
        return raw


def new_session(db: Session, user: User) -> tuple[Credential, str]:
    """Выдаёт 14-дневную cookie-сессию и отдельный CSRF-токен."""
    raw = secret("rv_session_")
    credential = Credential(
        digest=digest(raw),
        user_id=user.id,
        kind="session",
        csrf=secrets.token_urlsafe(32),
        expires_at=utcnow() + SESSION_TTL,
    )
    db.add(credential)
    db.flush()
    return credential, raw


def user_json(user: User) -> dict:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "active": user.active,
        "owner": user.owner,
        "state": "active" if user.active else "disabled" if user.password_hash else "invited",
    }


def lock_project_access(db: Session, principal: Principal, project_id: str) -> Project:
    """Сериализует изменения членства и проверяет полномочия после получения блокировки."""
    project = db.get(Project, project_id, with_for_update=True)
    if project is None:
        raise HTTPException(404, "Проект недоступен")
    if project_role(db, principal, project_id) != "owner":
        raise HTTPException(403, "Нужны права администратора проекта")
    return project


def session_response(request: Request, response: Response, db: Session, user: User) -> dict:
    """Завершает вход через пароль или Keycloak с единым сроком cookie и сессии."""
    credential, raw = new_session(db, user)
    db.commit()
    response.set_cookie(
        request.app.state.settings.session_cookie_name,
        raw,
        max_age=int(SESSION_TTL.total_seconds()),
        httponly=True,
        secure=request.app.state.settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return {"user": user_json(user), "csrfToken": credential.csrf}
