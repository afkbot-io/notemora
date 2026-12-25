"""Группы участников, их состав и подключения к проектам."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .auth import Principal, cabinet, db_session, lock_project_access, project_role
from .group_access import effective_memberships
from .models import GroupMember, ParticipantGroup, Project, ProjectGroup, Thread, User
from .time import utcnow

router = APIRouter(prefix="/api")
project_path = "/projects/{project_id}/groups"
project_path_parameters = {
    "parameters": [
        {"name": "project_id", "in": "path", "required": True, "schema": {"type": "string"}}
    ]
}
GroupRole = Literal["guest", "member"]


class GroupName(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class GroupRoleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: GroupRole


class GroupMemberUpdate(GroupRoleUpdate):
    email: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]


def can_edit(group: ParticipantGroup, principal: Principal) -> bool:
    return principal.user.owner or group.owner_id == principal.user.id


def require_group_manager(db: Session, principal: Principal, project_id: str | None) -> None:
    if project_id is not None:
        if project_role(db, principal, project_id) == "owner":
            return
    elif principal.user.owner:
        return
    else:
        access = effective_memberships.c
        if db.scalar(
            select(access.project_id)
            .where(access.user_id == principal.user.id, access.role == "owner")
            .limit(1)
        ):
            return
    raise HTTPException(403, "Нужны права администратора проекта")


def group_for_project(
    db: Session,
    principal: Principal,
    project_id: str | None,
    group_id: UUID,
    *,
    edit: bool = False,
    all_projects: bool = False,
) -> ParticipantGroup:
    require_group_manager(db, principal, project_id)
    group = db.get(ParticipantGroup, str(group_id), with_for_update=True, populate_existing=True)
    if not group or not (
        can_edit(group, principal)
        or (not edit and project_id and db.get(ProjectGroup, (project_id, group.id)))
    ):
        raise HTTPException(404, "Группа недоступна")
    if all_projects:
        projects = select(ProjectGroup.project_id).where(ProjectGroup.group_id == group.id)
        db.scalars(
            select(Project.id)
            .where(or_(Project.id == project_id, Project.id.in_(projects)))
            .order_by(Project.id)
            .with_for_update(of=Project)
        ).all()
    if project_id is not None:
        lock_project_access(db, principal, project_id)
    elif not principal.user.owner:
        require_group_manager(db, principal, None)
    return group


def group_rows(db: Session, principal: Principal, project_id: str | None) -> list[dict]:
    members = (
        select(GroupMember.group_id, func.count().label("total"))
        .group_by(GroupMember.group_id)
        .subquery()
    )
    projects = (
        select(ProjectGroup.group_id, func.count().label("total"))
        .group_by(ProjectGroup.group_id)
        .subquery()
    )
    query = (
        select(
            ParticipantGroup,
            ProjectGroup.role,
            func.coalesce(members.c.total, 0),
            func.coalesce(projects.c.total, 0),
        )
        .outerjoin(
            ProjectGroup,
            (ProjectGroup.group_id == ParticipantGroup.id)
            & (ProjectGroup.project_id == project_id),
        )
        .outerjoin(members, members.c.group_id == ParticipantGroup.id)
        .outerjoin(projects, projects.c.group_id == ParticipantGroup.id)
        .order_by(
            func.greatest(ParticipantGroup.updated_at, ProjectGroup.updated_at).desc().nulls_last(),
            ParticipantGroup.normalized_name,
            ParticipantGroup.id,
        )
    )
    if not principal.user.owner:
        query = query.where(
            or_(ParticipantGroup.owner_id == principal.user.id, ProjectGroup.group_id.is_not(None))
        )
    return [
        {
            "id": group.id,
            "name": group.name,
            "role": role,
            "editable": can_edit(group, principal),
            "memberCount": count,
            "projectCount": total,
        }
        for group, role, count, total in db.execute(query)
    ]


def clear_unavailable_assignees(
    db: Session, group_id: str, user_id: str | None = None, projects: list[str] | None = None
) -> None:
    affected = (
        projects
        if projects is not None
        else select(ProjectGroup.project_id).where(ProjectGroup.group_id == group_id)
    )
    member = effective_memberships.c
    stmt = update(Thread).where(
        Thread.project_id.in_(affected),
        Thread.assignee_id.is_not(None),
        ~select(member.user_id)
        .where(
            member.project_id == Thread.project_id,
            member.user_id == Thread.assignee_id,
            member.role.in_(("member", "moderator", "owner")),
        )
        .exists(),
    )
    if user_id:
        stmt = stmt.where(Thread.assignee_id == user_id)
    db.execute(stmt.values(assignee_id=None))


@router.get(project_path, openapi_extra=project_path_parameters)
@router.get("/groups")
def list_groups(
    request: Request, principal: Principal = Depends(cabinet), db: Session = Depends(db_session)
):
    project_id = request.path_params.get("project_id")
    require_group_manager(db, principal, project_id)
    return group_rows(db, principal, project_id)


@router.post(project_path, status_code=201, openapi_extra=project_path_parameters)
@router.post("/groups", status_code=201)
def create_group(
    request: Request,
    body: GroupName,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project_id = request.path_params.get("project_id")
    if project_id is not None:
        lock_project_access(db, principal, project_id)
    else:
        require_group_manager(db, principal, None)
    if any(ord(char) < 32 or ord(char) == 127 for char in body.name):
        raise HTTPException(422, "Название содержит управляющие символы")
    group = ParticipantGroup(
        name=body.name, normalized_name=body.name.casefold(), owner_id=principal.user.id
    )
    db.add(group)
    try:
        db.flush()
        result = {"id": group.id}
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Группа с таким названием уже есть") from exc
    return result


@router.patch(project_path + "/{group_id}", openapi_extra=project_path_parameters)
@router.patch("/groups/{group_id}")
def rename_group(
    request: Request,
    group_id: UUID,
    body: GroupName,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project_id = request.path_params.get("project_id")
    group = group_for_project(db, principal, project_id, group_id, edit=True)
    if any(ord(char) < 32 or ord(char) == 127 for char in body.name):
        raise HTTPException(422, "Название содержит управляющие символы")
    group.name, group.normalized_name = body.name, body.name.casefold()
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Группа с таким названием уже есть") from exc
    return {"ok": True}


@router.delete(
    project_path + "/{group_id}/definition", status_code=204, openapi_extra=project_path_parameters
)
@router.delete("/groups/{group_id}/definition", status_code=204)
def delete_group(
    request: Request,
    group_id: UUID,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project_id = request.path_params.get("project_id")
    group = group_for_project(db, principal, project_id, group_id, edit=True, all_projects=True)
    affected = list(
        db.scalars(select(ProjectGroup.project_id).where(ProjectGroup.group_id == group.id))
    )
    db.delete(group)
    db.flush()
    clear_unavailable_assignees(db, str(group_id), projects=affected)
    db.commit()
    return Response(status_code=204)


@router.put(project_path + "/{group_id}")
def grant_group(
    project_id: str,
    group_id: UUID,
    body: GroupRoleUpdate,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    group = group_for_project(db, principal, project_id, group_id)
    db.execute(
        insert(ProjectGroup)
        .values(project_id=project_id, group_id=group.id, role=body.role)
        .on_conflict_do_update(
            index_elements=[ProjectGroup.project_id, ProjectGroup.group_id],
            set_={"role": body.role, "updated_at": utcnow()},
        )
    )
    group.updated_at = utcnow()
    clear_unavailable_assignees(db, group.id, projects=[project_id])
    db.commit()
    return {"ok": True}


@router.delete(project_path + "/{group_id}", status_code=204)
def revoke_group(
    project_id: str,
    group_id: UUID,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    group = group_for_project(db, principal, project_id, group_id)
    db.execute(
        delete(ProjectGroup).where(
            ProjectGroup.project_id == project_id, ProjectGroup.group_id == group.id
        )
    )
    group.updated_at = utcnow()
    clear_unavailable_assignees(db, group.id, projects=[project_id])
    db.commit()
    return Response(status_code=204)


@router.get(project_path + "/{group_id}/members", openapi_extra=project_path_parameters)
@router.get("/groups/{group_id}/members")
def list_members(
    request: Request,
    group_id: UUID,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    require_group_manager(db, principal, request.path_params.get("project_id"))
    group = db.get(ParticipantGroup, str(group_id))
    if not group or not can_edit(group, principal):
        raise HTTPException(404, "Группа недоступна")
    rows = db.execute(
        select(User, GroupMember.role)
        .join(GroupMember, GroupMember.user_id == User.id)
        .where(GroupMember.group_id == group.id)
        .order_by(
            func.coalesce(GroupMember.updated_at, User.updated_at, User.created_at).desc(), User.id
        )
    )
    return [
        {"id": user.id, "name": user.name, "email": user.email, "role": role} for user, role in rows
    ]


@router.put(project_path + "/{group_id}/members", openapi_extra=project_path_parameters)
@router.put("/groups/{group_id}/members")
def set_member(
    request: Request,
    group_id: UUID,
    body: GroupMemberUpdate,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project_id = request.path_params.get("project_id")
    group = group_for_project(db, principal, project_id, group_id, edit=True, all_projects=True)
    user = db.scalar(select(User).where(User.email == str(body.email).strip().casefold()))
    if user is None:
        raise HTTPException(404, "Участник с такой почтой не найден")
    db.execute(
        insert(GroupMember)
        .values(group_id=group.id, user_id=user.id, role=body.role)
        .on_conflict_do_update(
            index_elements=[GroupMember.group_id, GroupMember.user_id],
            set_={"role": body.role, "updated_at": utcnow()},
        )
    )
    group.updated_at = utcnow()
    clear_unavailable_assignees(db, group.id, user.id)
    db.commit()
    return {"ok": True}


@router.delete(
    project_path + "/{group_id}/members/{user_id}",
    status_code=204,
    openapi_extra=project_path_parameters,
)
@router.delete("/groups/{group_id}/members/{user_id}", status_code=204)
def remove_member(
    request: Request,
    group_id: UUID,
    user_id: UUID,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project_id = request.path_params.get("project_id")
    group = group_for_project(db, principal, project_id, group_id, edit=True, all_projects=True)
    db.execute(
        delete(GroupMember).where(
            GroupMember.group_id == group.id, GroupMember.user_id == str(user_id)
        )
    )
    group.updated_at = utcnow()
    clear_unavailable_assignees(db, group.id, str(user_id))
    db.commit()
    return Response(status_code=204)
