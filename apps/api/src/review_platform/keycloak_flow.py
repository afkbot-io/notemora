"""Одноразовое подтверждение входа и привязка учётной записи."""

from fastapi import HTTPException, Request, Response
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .auth import digest
from .config import Settings
from .keycloak import TOKEN_LENGTH
from .models import KeycloakBinding, KeycloakFlow, User
from .time import utcnow

LINK_COOKIE = "notemora_keycloak_link"
COOKIE_PATH = "/api/auth"
MAX_FLOWS = 1000


def config_for(request: Request) -> Settings:
    settings = request.app.state.settings
    if not settings.keycloak_issuer:
        raise HTTPException(404, "Вход через Keycloak отключён")
    return settings


def policy(settings: Settings) -> str:
    return digest(
        settings.keycloak_issuer + "\n" + settings.keycloak_client_id + "\n" + settings.web_origin
    )


def take_flow(db: Session, settings: Settings, state: str, browser: str, phase: str):
    """Атомарно забирает попытку входа с проверкой браузера, фазы и срока."""
    return db.execute(
        delete(KeycloakFlow)
        .where(
            KeycloakFlow.id == digest(state),
            KeycloakFlow.browser == digest(browser),
            KeycloakFlow.phase == phase,
            KeycloakFlow.policy == policy(settings),
            KeycloakFlow.expires_at > utcnow(),
        )
        .returning(
            KeycloakFlow.target, KeycloakFlow.nonce, KeycloakFlow.verifier, KeycloakFlow.subject
        )
    ).one_or_none()


def link_after_password(request: Request, response: Response, db: Session, user: User) -> None:
    """Связывает внешний идентификатор только после подтверждения пароля."""
    settings = config_for(request)
    proof = request.cookies.get(LINK_COOKIE, "")
    flow = take_flow(db, settings, proof, proof, "link") if len(proof) == TOKEN_LENGTH else None
    if flow is None or not flow.subject:
        raise HTTPException(409, "Начните вход через Keycloak заново")
    db.execute(
        insert(KeycloakBinding)
        .values(
            issuer=settings.keycloak_issuer,
            subject=flow.subject,
            user_id=user.id,
        )
        .on_conflict_do_nothing()
    )
    binding = db.get(KeycloakBinding, (settings.keycloak_issuer, flow.subject))
    if binding is None or binding.user_id != user.id:
        db.commit()
        raise HTTPException(409, "Этот аккаунт уже связан с другой учётной записью")
    response.delete_cookie(LINK_COOKIE, path=COOKIE_PATH)
