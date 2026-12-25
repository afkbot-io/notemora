"""Единая проекция прямого и группового доступа."""

from sqlalchemy import case, func, select, union_all
from sqlalchemy.orm import Session

from .models import GroupMember, Membership, ProjectGroup

_roles = {"guest": 1, "member": 2, "moderator": 3, "owner": 4}
_direct = select(
    Membership.project_id,
    Membership.user_id,
    Membership.updated_at.label("activity"),
    case(_roles, value=Membership.role).label("rank"),
)
_inherited = select(
    ProjectGroup.project_id,
    GroupMember.user_id,
    func.greatest(GroupMember.updated_at, ProjectGroup.updated_at).label("activity"),
    case(
        ((ProjectGroup.role == "member") & (GroupMember.role == "member"), 2),
        else_=1,
    ).label("rank"),
).join_from(GroupMember, ProjectGroup, GroupMember.group_id == ProjectGroup.group_id)
_sources = union_all(_direct, _inherited).subquery()
effective_memberships = (
    select(
        _sources.c.project_id,
        _sources.c.user_id,
        func.max(_sources.c.activity).label("activity"),
        case({rank: role for role, rank in _roles.items()}, value=func.max(_sources.c.rank)).label(
            "role"
        ),
    )
    .group_by(_sources.c.project_id, _sources.c.user_id)
    .subquery()
)


def effective_role(db: Session, project_id: str, user_id: str) -> str | None:
    access = effective_memberships.c
    return db.scalar(
        select(access.role).where(access.project_id == project_id, access.user_id == user_id)
    )
