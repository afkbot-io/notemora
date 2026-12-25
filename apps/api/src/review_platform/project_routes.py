"""Проекты, членство и приглашения в независимый сервис."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, func, literal, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .account_schemas import (
    UserCreate,
    UserRoleUpdate,
    UserState,
)
from .auth import (
    Principal,
    authenticate,
    cabinet,
    create_invitation,
    db_session,
    lock_project_access,
    owner,
    project_role,
    require_project_team,
    user_json,
)
from .group_access import effective_memberships, effective_role
from .models import Credential, Invitation, Membership, Project, ProjectOrigin, Thread, User
from .project_schemas import (
    MemberCreate,
    MemberRoleUpdate,
    ProjectCreate,
)
from .roles import can_manage_project
from .site_quotas import SiteQuotas
from .time import utcnow

router = APIRouter(prefix="/api")


def project_json(project: Project, role: str, origins: list[str]) -> dict:
    result = {"id": project.id, "name": project.name, "role": role, "origins": origins}
    if project.site_quotas:
        result["siteQuotas"] = SiteQuotas.model_validate(project.site_quotas).model_dump(
            by_alias=True
        )
    return result


@router.get("/projects")
def projects(principal: Principal = Depends(authenticate), db: Session = Depends(db_session)):
    role = literal("owner") if principal.user.owner else effective_memberships.c.role
    query = (
        select(Project, role, ProjectOrigin.origin)
        .outerjoin(ProjectOrigin)
        .order_by(
            func.coalesce(Project.updated_at, Project.created_at).desc(),
            Project.id,
            ProjectOrigin.origin,
        )
    )
    if not principal.user.owner:
        access = effective_memberships.c
        query = query.join(effective_memberships, access.project_id == Project.id).where(
            access.user_id == principal.user.id
        )
    if principal.limits_projects:
        query = query.where(Project.id.in_(principal.credential.project_ids))
    result: dict[str, dict] = {}
    for project, access_role, origin in db.execute(query):
        if project.id not in result:
            result[project.id] = project_json(project, access_role, [])
        if origin is not None:
            result[project.id]["origins"].append(origin)
    return list(result.values())


@router.post("/projects", status_code=201)
def create_project(
    body: ProjectCreate, principal: Principal = Depends(owner), db: Session = Depends(db_session)
):
    project = Project(name=body.name)
    db.add(project)
    db.flush()
    db.add(Membership(project_id=project.id, user_id=principal.user.id, role="owner"))
    for origin in body.origins:
        db.add(ProjectOrigin(project_id=project.id, origin=origin))
    db.commit()
    return project_json(project, "owner", body.origins)


@router.put("/projects/{project_id}")
def edit_project(
    project_id: str,
    body: ProjectCreate,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project = db.get(Project, project_id, with_for_update=True)
    role = project_role(db, principal, project_id)
    require_project_team(role)
    project.updated_at = utcnow()
    project.name = body.name

    db.execute(delete(ProjectOrigin).where(ProjectOrigin.project_id == project_id))
    for origin in body.origins:
        db.add(ProjectOrigin(project_id=project_id, origin=origin))
    db.commit()
    return project_json(project, role, body.origins)


@router.delete("/projects/{project_id}", status_code=204)
def remove_project(
    project_id: str,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    """Закрывает проект и его сайты. Строки снимков остаются до фоновой очистки файлов."""
    project = lock_project_access(db, principal, project_id)
    db.delete(project)
    db.commit()


def clear_assignments(db: Session, project_id: str, user_id: str) -> None:
    db.flush()
    if can_manage_project(effective_role(db, project_id, user_id) or ""):
        return
    db.execute(
        update(Thread)
        .where(Thread.project_id == project_id, Thread.assignee_id == user_id)
        .values(assignee_id=None)
    )


def check_role_change(principal: Principal, user_id: str, role: str) -> None:
    if user_id == principal.user.id and role != "owner":
        raise HTTPException(409, "Свою роль администратора проекта менять нельзя")


def project_member_json(user: User, role: str, direct_role: str | None) -> dict:
    return {
        **user_json(user),
        "role": direct_role or role,
        "effectiveRole": role,
        "direct": direct_role is not None,
    }


@router.get("/projects/{project_id}/members")
def members(
    project_id: str, principal: Principal = Depends(cabinet), db: Session = Depends(db_session)
):
    require_project_team(project_role(db, principal, project_id))
    access = effective_memberships.c
    rows = db.execute(
        select(User, Membership.role, access.role)
        .join(effective_memberships, access.user_id == User.id)
        .outerjoin(
            Membership, (Membership.user_id == User.id) & (Membership.project_id == project_id)
        )
        .where(access.project_id == project_id)
        .order_by(func.coalesce(access.activity, User.updated_at, User.created_at).desc(), User.id)
    )
    return [project_member_json(user, role, direct_role) for user, direct_role, role in rows]


@router.post("/projects/{project_id}/members", status_code=201)
def add_member(
    project_id: str,
    body: MemberCreate,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    lock_project_access(db, principal, project_id)
    user = db.scalar(select(User).where(User.email == body.email.strip().casefold()))
    if user is None:
        raise HTTPException(422, "Сначала создайте аккаунт участника")
    check_role_change(principal, user.id, body.role)
    db.execute(
        insert(Membership)
        .values(project_id=project_id, user_id=user.id, role=body.role)
        .on_conflict_do_update(
            index_elements=[Membership.project_id, Membership.user_id],
            set_={"role": body.role, "updated_at": utcnow()},
        )
    )
    if not can_manage_project(body.role):
        clear_assignments(db, project_id, user.id)
    role = effective_role(db, project_id, user.id) or body.role
    result = project_member_json(user, role, body.role)
    db.commit()
    return result


@router.patch("/projects/{project_id}/members/{user_id}")
def edit_member_role(
    project_id: str,
    user_id: str,
    body: MemberRoleUpdate,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    lock_project_access(db, principal, project_id)
    membership = db.get(Membership, (project_id, user_id))
    if membership is None:
        raise HTTPException(404, "Участник недоступен")
    check_role_change(principal, user_id, body.role)
    membership.role = body.role
    if not can_manage_project(body.role):
        clear_assignments(db, project_id, user_id)
    role = effective_role(db, project_id, user_id) or body.role
    result = project_member_json(db.get(User, user_id), role, body.role)
    db.commit()
    return result


@router.delete("/projects/{project_id}/members/{user_id}", status_code=204)
def remove_member(
    project_id: str,
    user_id: str,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    lock_project_access(db, principal, project_id)
    membership = db.get(Membership, (project_id, user_id))
    if membership is None:
        raise HTTPException(404, "Участник недоступен")
    if user_id == principal.user.id:
        raise HTTPException(409, "Нельзя удалить себя из проекта")
    db.delete(membership)
    clear_assignments(db, project_id, user_id)
    db.commit()


@router.get("/users")
def users(principal: Principal = Depends(owner), db: Session = Depends(db_session)):
    return [
        user_json(row)
        for row in db.scalars(
            select(User).order_by(func.coalesce(User.updated_at, User.created_at).desc(), User.id)
        )
    ]


@router.post("/users", status_code=201)
def invite(
    body: UserCreate, principal: Principal = Depends(owner), db: Session = Depends(db_session)
):
    """Создаёт приглашение и, если указан проект, сразу добавляет в него участника."""
    project = db.get(Project, str(body.project_id)) if body.project_id else None
    if body.project_id and project is None:
        raise HTTPException(404, "Проект недоступен")
    if db.scalar(select(User.id).where(User.email == body.email)):
        raise HTTPException(409, "Аккаунт с этим email уже существует")
    user = User(email=body.email, name=body.name)
    db.add(user)
    db.flush()
    if project is not None:
        db.add(Membership(project_id=project.id, user_id=user.id, role=body.project_role))
    raw = create_invitation(db, user)
    db.commit()
    return {**user_json(user), "activationToken": raw}


@router.post("/users/{user_id}/invitation", status_code=201)
def renew_invitation(
    user_id: str, principal: Principal = Depends(owner), db: Session = Depends(db_session)
):
    user = db.scalar(select(User).where(User.id == user_id).with_for_update())
    if user is None or user.active:
        raise HTTPException(409, "Приглашение доступно только неактивированному аккаунту")
    db.execute(update(Invitation).where(Invitation.user_id == user_id).values(used=True))
    raw = create_invitation(db, user)
    db.commit()
    return {"activationToken": raw}


@router.patch("/users/{user_id}")
def user_state(
    user_id: str,
    body: UserState,
    principal: Principal = Depends(owner),
    db: Session = Depends(db_session),
):
    user = db.get(User, user_id, with_for_update=True, populate_existing=True)
    if user is None:
        raise HTTPException(404, "Аккаунт недоступен")
    if user.owner or (body.active and not user.password_hash):
        raise HTTPException(409, "Для этого аккаунта изменение недоступно")
    if not body.active:
        db.execute(update(Credential).where(Credential.user_id == user.id).values(revoked=True))
        db.execute(update(Thread).where(Thread.assignee_id == user.id).values(assignee_id=None))
    user.active = body.active
    db.commit()
    return user_json(user)


@router.patch("/users/{user_id}/role")
def user_role(
    user_id: str,
    body: UserRoleUpdate,
    principal: Principal = Depends(owner),
    db: Session = Depends(db_session),
):
    """Меняет роль другого аккаунта на момент запроса под блокировкой обеих записей."""
    actor_id = principal.user.id
    if user_id == actor_id:
        raise HTTPException(409, "Свою роль менять нельзя")
    users = {
        row.id: row
        for row in db.scalars(
            select(User)
            .where(User.id.in_([actor_id, user_id]))
            .order_by(User.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    actor = users.get(actor_id)
    if actor is None or not actor.active or not actor.owner:
        raise HTTPException(403, "Нужны права администратора")
    user = users.get(user_id)
    if user is None:
        raise HTTPException(404, "Аккаунт недоступен")
    if body.owner and not user.active:
        raise HTTPException(409, "Администратором можно назначить активного участника")
    user.owner = body.owner
    db.commit()
    return user_json(user)
