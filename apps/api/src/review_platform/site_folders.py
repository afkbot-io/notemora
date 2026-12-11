"""Каталог сайтов проекта и проверка назначения папки."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from .auth import (
    Principal,
    authenticate,
    db_session,
    project_role,
    require_project_team,
    require_scope,
)
from .models import Project, PublishedSite, SiteFolder
from .schemas import ShortText, Wire

router = APIRouter(prefix="/api/v1/projects/{project_id}/site-folders")
MAX_FOLDERS = 200


class FolderCreate(Wire):
    name: ShortText
    parent_id: UUID | None = None


class FolderUpdate(Wire):
    name: ShortText | None = None
    parent_id: UUID | None = None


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


def folder_json(folder: SiteFolder) -> dict:
    return {"id": folder.id, "parentId": folder.parent_id, "name": folder.name}


def project_folders(db: Session, project_id: str) -> list[SiteFolder]:
    return list(
        db.scalars(
            select(SiteFolder)
            .where(SiteFolder.project_id == project_id)
            .order_by(SiteFolder.name, SiteFolder.id)
        )
    )


def catalog_for_edit(db: Session, principal: Principal, project_id: str) -> dict[str, SiteFolder]:
    publisher(db, principal, project_id)
    lock_catalog(db, project_id)
    return {folder.id: folder for folder in project_folders(db, project_id)}


def folder_from_catalog(folders: dict[str, SiteFolder], folder_id: str) -> SiteFolder:
    folder = folders.get(folder_id)
    if folder is None:
        raise HTTPException(404, "Папка недоступна")
    return folder


def check_folder_name(name: str, siblings: set[str]) -> None:
    if any(ord(char) < 32 or ord(char) == 127 for char in name):
        raise HTTPException(422, "Укажите название папки без управляющих символов")
    if name.casefold() in siblings:
        raise HTTPException(409, "Папка с таким названием уже есть на этом уровне")


def sibling_names(
    folders: dict[str, SiteFolder], parent_id: str | None, exclude: str | None = None
) -> set[str]:
    return {
        item.name.casefold()
        for item in folders.values()
        if item.parent_id == parent_id and item.id != exclude
    }


@router.get("")
def list_folders(
    project_id: UUID,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    scope = str(project_id)
    project_catalog_access(db, principal, scope)
    return [folder_json(folder) for folder in project_folders(db, scope)]


@router.post("", status_code=201)
def create_folder(
    project_id: UUID,
    body: FolderCreate,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    scope = str(project_id)
    folders = catalog_for_edit(db, principal, scope)
    if len(folders) >= MAX_FOLDERS:
        raise HTTPException(409, "В проекте может быть до 200 папок сайтов")
    parent_id = folder_from_catalog(folders, str(body.parent_id)).id if body.parent_id else None
    check_folder_name(body.name, sibling_names(folders, parent_id))
    folder = SiteFolder(project_id=scope, name=body.name, parent_id=parent_id)
    db.add(folder)
    db.flush()
    result = folder_json(folder)
    db.commit()
    return result


@router.patch("/{folder_id}")
def edit_folder(
    project_id: UUID,
    folder_id: UUID,
    body: FolderUpdate,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    folders = catalog_for_edit(db, principal, str(project_id))
    folder = folder_from_catalog(folders, str(folder_id))
    if "parent_id" in body.model_fields_set:
        parent = folder_from_catalog(folders, str(body.parent_id)) if body.parent_id else None
        ancestor = parent
        while ancestor:
            if ancestor.id == folder.id:
                raise HTTPException(422, "Папку нельзя переместить в себя или в её подпапку")
            ancestor = folders.get(ancestor.parent_id) if ancestor.parent_id else None
        folder.parent_id = parent.id if parent else None
    name = body.name if body.name is not None else folder.name
    check_folder_name(name, sibling_names(folders, folder.parent_id, folder.id))
    folder.name = name
    result = folder_json(folder)
    db.commit()
    return result


@router.delete("/{folder_id}", status_code=204)
def remove_folder(
    project_id: UUID,
    folder_id: UUID,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    scope = str(project_id)
    folders = catalog_for_edit(db, principal, scope)
    folder = folder_from_catalog(folders, str(folder_id))
    siblings = sibling_names(folders, folder.parent_id, folder.id)
    children = [child for child in folders.values() if child.parent_id == folder.id]
    for child in children:
        if child.name.casefold() in siblings:
            raise HTTPException(
                409,
                "На уровень выше уже есть одноимённая папка. Переместите или переименуйте подпапку.",
            )
        child.parent_id = folder.parent_id
    db.execute(
        update(PublishedSite)
        .where(PublishedSite.project_id == scope, PublishedSite.folder_id == folder.id)
        .values(folder_id=folder.parent_id)
    )
    db.flush()
    db.delete(folder)
    db.commit()
