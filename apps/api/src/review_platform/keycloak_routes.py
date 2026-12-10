"""Вход через Keycloak и привязка после проверки локального пароля."""

from datetime import timedelta

import httpx
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from starlette.responses import RedirectResponse

from .auth import db_session, digest
from .config import Settings
from .keycloak import (
    FLOW_SECONDS,
    ServiceAccessDenied,
    authorization_url,
    local_target,
    random_token,
    subject_for_code,
    with_status,
)
from .models import KeycloakBinding, KeycloakFlow, User
from .time import utcnow

router = APIRouter(prefix="/api/auth/keycloak")
FLOW_COOKIE = "notemora_keycloak_flow"
LINK_COOKIE = "notemora_keycloak_link"
COOKIE_PATH = "/api/auth"
MAX_FLOWS = 1000


def config_for(request: Request) -> Settings:
    settings = request.app.state.settings
    if not settings.keycloak_issuer:
        raise HTTPException(404, "Вход через Keycloak отключён")
    return settings


def set_flow_cookie(response: Response, settings: Settings, name: str, token: str) -> None:
    response.set_cookie(
        name,
        token,
        max_age=FLOW_SECONDS,
        path=COOKIE_PATH,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )


def policy(settings: Settings) -> str:
    return digest(
        settings.keycloak_issuer + "\n" + settings.keycloak_client_id + "\n" + settings.web_origin
    )


def take_flow(db: Session, settings: Settings, state: str, browser: str, phase: str):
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


@router.get("")
def keycloak_config(request: Request):
    return {"enabled": bool(request.app.state.settings.keycloak_issuer)}


@router.get("/login")
def start_login(request: Request, returnTo: str = "/", db: Session = Depends(db_session)):
    settings = config_for(request)
    state, nonce, verifier, browser = (random_token() for _ in range(4))
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(917604721)))
    db.execute(delete(KeycloakFlow).where(KeycloakFlow.expires_at <= utcnow()))
    if (db.scalar(select(func.count()).select_from(KeycloakFlow)) or 0) >= MAX_FLOWS:
        return RedirectResponse(with_status(local_target(returnTo), "failed"), status_code=303)
    db.add(
        KeycloakFlow(
            id=digest(state),
            browser=digest(browser),
            policy=policy(settings),
            phase="auth",
            target=local_target(returnTo),
            nonce=nonce,
            verifier=verifier,
            expires_at=utcnow() + timedelta(seconds=FLOW_SECONDS),
        )
    )
    db.commit()
    response = RedirectResponse(
        authorization_url(
            settings.keycloak_issuer,
            settings.keycloak_client_id,
            settings.web_origin,
            state,
            nonce,
            verifier,
        ),
        status_code=303,
    )
    set_flow_cookie(response, settings, FLOW_COOKIE, browser)
    return response


@router.get("/callback")
def callback(
    request: Request,
    state: str = "",
    code: str = "",
    iss: str = "",
    db: Session = Depends(db_session),
):
    settings = config_for(request)
    browser = request.cookies.get(FLOW_COOKIE, "")
    flow = (
        take_flow(db, settings, state, browser, "auth")
        if len(state) == len(browser) == 43
        else None
    )
    db.commit()
    if flow is None:
        return RedirectResponse(with_status("/", "failed"), status_code=303)
    target = flow.target
    response = RedirectResponse(with_status(target, "failed"), status_code=303)
    response.delete_cookie(FLOW_COOKIE, path=COOKIE_PATH)
    if not 1 <= len(code) <= 2048 or (iss and iss != settings.keycloak_issuer):
        return response
    try:
        subject = subject_for_code(
            settings.keycloak_issuer,
            settings.keycloak_client_id,
            settings.keycloak_client_secret.get_secret_value(),
            settings.web_origin,
            code,
            flow.nonce,
            flow.verifier,
            settings.keycloak_access_role,
        )
    except ServiceAccessDenied:
        response.headers["location"] = with_status(target, "denied")
        return response
    except (httpx.HTTPError, jwt.PyJWTError, ValueError):
        return response
    binding = db.get(KeycloakBinding, (settings.keycloak_issuer, subject))
    if binding:
        user = db.get(User, binding.user_id)
        if user and user.active:
            from .auth_routes import session_response

            session_response(request, response, db, user)
            response.headers["location"] = target
        return response
    proof = random_token()
    db.add(
        KeycloakFlow(
            id=digest(proof),
            browser=digest(proof),
            policy=policy(settings),
            phase="link",
            target=target,
            subject=subject,
            expires_at=utcnow() + timedelta(seconds=FLOW_SECONDS),
        )
    )
    db.commit()
    response.headers["location"] = with_status(target, "link")
    set_flow_cookie(response, settings, LINK_COOKIE, proof)
    return response


def link_after_password(request: Request, response: Response, db: Session, user: User) -> None:
    settings = config_for(request)
    proof = request.cookies.get(LINK_COOKIE, "")
    flow = take_flow(db, settings, proof, proof, "link") if len(proof) == 43 else None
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
