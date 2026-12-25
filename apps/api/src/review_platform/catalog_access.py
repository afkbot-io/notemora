"""Общие проверки прав и блокировки для папок и публикаций."""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .auth import Principal, project_role, require_project_team, require_scope
from .models import Project, SiteFolder


def project_catalog_access(db: Session, principal: Principal, project_id: str) -> None:
    if principal.credential.kind == "widget":
        raise HTTPException(403, "Каталог сайтов доступен в кабинете или по PAT")
    project_role(db, principal, project_id)
    if "sites:publish" not in principal.credential.scopes:
        require_scope(principal, "comments:read")


def lock_catalog(db: Session, project_id: str) -> None:
    """Сериализует публикации, изменение дерева и перемещение сайтов."""
    if db.scalar(select(Project.id).where(Project.id == project_id).with_for_update()) is None:
        raise HTTPException(404, "Проект недоступен")


def site_folder(db: Session, project_id: str, folder_id: UUID | None) -> str | None:
    if folder_id is None:
        return None
    row = db.get(SiteFolder, str(folder_id))
    if row is None or row.project_id != project_id:
        raise HTTPException(404, "Папка недоступна")
    return row.id


def publisher(db: Session, principal: Principal, project_id: str) -> None:
    require_scope(principal, "sites:publish")
    require_project_team(project_role(db, principal, project_id))
