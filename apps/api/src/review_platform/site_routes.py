"""Каталог, сравнение и публикация сборок."""

from dataclasses import dataclass
from datetime import UTC, timedelta
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from pydantic import Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session, aliased

from .auth import (
    Principal,
    authenticate,
    cabinet,
    db_session,
)
from .catalog_access import lock_catalog, project_catalog_access, publisher, site_folder
from .config import Settings
from .group_access import effective_role
from .models import PublishedSite, PublishedSiteFile, PublishedSiteVersion, User
from .schemas import ShortText, Wire
from .site_documents import view_target
from .site_thumbnails import gallery_cover, legacy_thumbnail
from .site_versions import available_versions, sdk_source, version_deadline
from .sites import (
    DEFAULT_DURATION_DAYS,
    MAX_ARCHIVE,
    MAX_DURATION_DAYS,
    MAX_ENTRIES,
    MAX_SITES,
    PublishFile,
    active_publication,
    active_site,
    cabinet_site_url,
    has_site_history,
    load_site_files,
    unpack_site,
)
from .time import utcnow

router = APIRouter(prefix="/api")
project_path = "/v1/projects/{project_id}/sites"


class Duration(Wire):
    duration_days: Annotated[int, Field(strict=True, ge=0, le=MAX_DURATION_DAYS)] | None = None


class PublishSiteFiles(Duration):
    name: ShortText
    files: list[PublishFile] = Field(min_length=1, max_length=MAX_ENTRIES)
    spa: bool = False


class PublishSiteInFolder(PublishSiteFiles):
    folder_id: UUID | None = None


class SiteMetadata(Duration):
    public: bool | None = Field(default=None, strict=True)
    folder_id: UUID | None = None
    owner_id: UUID | None = None


@dataclass
class SiteUpload:
    file: UploadFile
    name: str
    spa: bool
    folder_id: UUID | None
    duration_days: int | None


def upload_form(
    file: Annotated[UploadFile, File()],
    name: Annotated[str, Form(min_length=1, max_length=160)],
    spa: Annotated[bool, Form()] = False,
    folder_id: Annotated[UUID | None, Form(alias="folderId")] = None,
    duration_days: Annotated[
        int | None, Form(alias="durationDays", ge=0, le=MAX_DURATION_DAYS)
    ] = None,
) -> SiteUpload:
    return SiteUpload(file, name, spa, folder_id, duration_days)


def site_json(
    settings: Settings, site: PublishedSite, owner_name: str | None, creator_name: str | None
) -> dict:
    active = site.active()
    return {
        "id": site.id,
        "projectId": site.project_id,
        "publicUrl": view_target(settings.web_origin, "/", site.share_id)
        if site.share_id and active
        else None,
        "coverPath": site.cover_path,
        "creator": {"id": site.creator_id, "name": creator_name} if creator_name else None,
        "folderId": site.folder_id,
        "owner": {"id": site.owner_id, "name": owner_name} if owner_name is not None else None,
        "name": site.name,
        "version": site.version,
        "spa": site.spa,
        "url": cabinet_site_url(settings, site.id) if active else None,
        "publishedAt": site.published_at.astimezone(UTC),
        "durationDays": site.duration_days,
        "expiresAt": site.expires_at.astimezone(UTC) if site.expires_at else None,
    }


@router.get(project_path)
def list_sites(
    project_id: UUID,
    request: Request,
    include_expired: bool = False,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    project_catalog_access(db, principal, str(project_id))
    now = utcnow()
    visible = active_publication(now)
    if include_expired:
        visible = or_(visible, has_site_history(now))
    creator = aliased(User)
    rows = db.execute(
        select(PublishedSite, User.name, creator.name)
        .outerjoin(creator, creator.id == PublishedSite.creator_id)
        .outerjoin(User, User.id == PublishedSite.owner_id)
        .where(PublishedSite.project_id == str(project_id), visible)
        .order_by(
            func.coalesce(PublishedSite.updated_at, PublishedSite.published_at).desc(),
            PublishedSite.id,
        )
    )
    return [
        site_json(request.app.state.settings, site, name, author) for site, name, author in rows
    ]


@router.get(project_path + "/{site_id}/versions")
def list_site_versions(
    project_id: UUID,
    site_id: UUID,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    project_catalog_access(db, principal, str(project_id))
    site = active_site(db, str(site_id))
    if not site or site.project_id != str(project_id):
        raise HTTPException(404, "Сайт недоступен")
    url = cabinet_site_url(request.app.state.settings, site.id)
    return {
        "siteId": site.id,
        "latestVersion": site.version,
        "versions": [
            {
                "version": build.version,
                "publishedAt": build.published_at,
                "expiresAt": version_deadline(site, build),
                "url": f"{url}?__notemora_version={build.version}",
                "spa": build.spa,
            }
            for build in available_versions(db, site, utcnow())
        ],
    }


@router.get(project_path + "/{site_id}/diff")
def site_diff(
    project_id: UUID,
    site_id: UUID,
    before: int,
    after: int,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Сравнивает содержимое файлов на сервере и возвращает только пути."""
    project_catalog_access(db, principal, str(project_id))
    if before == after:
        raise HTTPException(422, "Выберите разные версии")
    site = active_site(db, str(site_id))
    if (
        not site
        or site.project_id != str(project_id)
        or not {before, after}
        <= {v.version for v in available_versions(db, site, utcnow(), versions=(before, after))}
    ):
        raise HTTPException(404, "Сборка недоступна")

    def files(version: int):
        return (
            select(PublishedSiteFile.path, PublishedSiteFile.content)
            .where(PublishedSiteFile.site_id == site.id, PublishedSiteFile.version == version)
            .subquery()
        )

    left, right = files(before), files(after)
    rows = db.execute(
        select(left.c.path, right.c.path, left.c.content == right.c.content)
        .select_from(left.join(right, left.c.path == right.c.path, full=True))
        .order_by(func.coalesce(left.c.path, right.c.path))
    )
    result = {"added": [], "removed": [], "changed": [], "unchanged": 0}
    for old, new, same in rows:
        if same:
            result["unchanged"] += 1
        elif old is None:
            result["added"].append(new)
        elif new is None:
            result["removed"].append(old)
        else:
            result["changed"].append(old)
    return result


@router.post(project_path + "/files", status_code=201)
def publish_files(
    project_id: UUID,
    body: PublishSiteInFolder,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        load_site_files(body.files),
        body.name,
        body.spa,
        owner_id=principal.user.id,
        folder_id=body.folder_id,
        duration_days=body.duration_days,
    )


@router.put(project_path + "/{site_id}/files")
def replace_files(
    project_id: UUID,
    site_id: UUID,
    body: PublishSiteFiles,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        load_site_files(body.files),
        body.name,
        body.spa,
        str(site_id),
        duration_days=body.duration_days,
    )


@router.post(project_path, status_code=201)
def publish(
    project_id: UUID,
    request: Request,
    upload: SiteUpload = Depends(upload_form),
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        unpack_site(upload.file.file.read(MAX_ARCHIVE + 1)),
        upload.name,
        upload.spa,
        owner_id=principal.user.id,
        folder_id=upload.folder_id,
        duration_days=upload.duration_days,
    )


@router.put(project_path + "/{site_id}")
def replace(
    project_id: UUID,
    site_id: UUID,
    request: Request,
    upload: SiteUpload = Depends(upload_form),
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    if upload.folder_id is not None:
        raise HTTPException(422, "Переместите сайт отдельно от обновления сборки")
    return save_site(
        db,
        request.app.state.settings,
        str(project_id),
        unpack_site(upload.file.file.read(MAX_ARCHIVE + 1)),
        upload.name,
        upload.spa,
        str(site_id),
        duration_days=upload.duration_days,
    )


def save_site(
    db: Session,
    settings: Settings,
    project_id: str,
    files: dict[str, bytes],
    name: str,
    spa: bool,
    site_id: str | None = None,
    *,
    duration_days: int | None = None,
    owner_id: str | None = None,
    folder_id: UUID | None = None,
) -> dict:
    if settings.environment == "production" and not sdk_source(settings, "review.js").is_file():
        raise HTTPException(503, "Сборка виджета Notemora недоступна на сервере")
    if not name.strip() or any(ord(char) < 32 or ord(char) == 127 for char in name):
        raise HTTPException(422, "Укажите название сайта без управляющих символов")
    cover_path, thumbnail = gallery_cover(files)
    if site_id is None:
        lock_catalog(db, project_id)
        destination = site_folder(db, project_id, folder_id)
        count = db.scalar(
            select(func.count())
            .select_from(PublishedSite)
            .where(PublishedSite.project_id == project_id, active_publication(utcnow()))
        )
        if count >= MAX_SITES:
            raise HTTPException(409, f"В проекте может быть до {MAX_SITES} активных сайтов")
        site = PublishedSite(
            project_id=project_id,
            version=1,
            creator_id=owner_id,
            owner_id=owner_id,
            folder_id=destination,
        )
        db.add(site)
    else:
        site = db.scalar(
            select(PublishedSite)
            .where(PublishedSite.id == site_id, PublishedSite.project_id == project_id)
            .with_for_update()
        )
        if site is None or not site.active():
            raise HTTPException(404, "Активный сайт недоступен")
        site.version += 1
    site.cover_path = cover_path
    site.name = name.strip()
    site.spa = spa
    site.published_at = utcnow()
    if duration_days is not None:
        site.duration_days = duration_days
    elif site_id is None:
        site.duration_days = DEFAULT_DURATION_DAYS
    site.expires_at = (
        site.published_at + timedelta(days=site.duration_days) if site.duration_days else None
    )
    db.flush()
    db.add(
        PublishedSiteVersion(
            site_id=site.id,
            version=site.version,
            spa=spa,
            published_at=site.published_at,
            thumbnail=thumbnail,
        )
    )
    db.flush()
    db.add_all(
        [
            PublishedSiteFile(site_id=site.id, version=site.version, path=path, content=content)
            for path, content in files.items()
        ]
    )
    result = serialize_site(db, settings, site)
    db.commit()
    return result


def serialize_site(db: Session, settings: Settings, site: PublishedSite) -> dict:
    name = db.scalar(select(User.name).where(User.id == site.owner_id)) if site.owner_id else None
    creator = db.get(User, site.creator_id) if site.creator_id else None
    return site_json(settings, site, name, creator.name if creator else None)


@router.patch(project_path + "/{site_id}")
def edit_site_metadata(
    project_id: UUID,
    site_id: UUID,
    body: SiteMetadata,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    scope = str(project_id)
    publisher(db, principal, scope)
    lock_catalog(db, scope)
    site = db.scalar(
        select(PublishedSite)
        .where(PublishedSite.id == str(site_id), PublishedSite.project_id == scope)
        .with_for_update()
    )
    if site is None or not site.active():
        raise HTTPException(404, "Активный сайт недоступен")
    if body.public is not None:
        site.share_id = (site.share_id or str(uuid4())) if body.public else None
    if body.duration_days is not None:
        site.duration_days = body.duration_days
        site.expires_at = (
            utcnow() + timedelta(days=body.duration_days) if body.duration_days else None
        )
    if "folder_id" in body.model_fields_set:
        site.folder_id = site_folder(db, scope, body.folder_id)
    if "owner_id" in body.model_fields_set:
        user = db.get(User, str(body.owner_id)) if body.owner_id else None
        if body.owner_id and (
            user is None
            or not user.active
            or (user.id != principal.user.id and effective_role(db, scope, user.id) is None)
        ):
            raise HTTPException(422, "Выберите активного участника проекта")
        site.owner_id = user.id if user else None
    result = serialize_site(db, request.app.state.settings, site)
    db.commit()
    return result


@router.delete(project_path + "/{site_id}", status_code=204)
def unpublish(
    project_id: UUID,
    site_id: UUID,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    publisher(db, principal, str(project_id))
    site = db.scalar(
        select(PublishedSite)
        .where(PublishedSite.id == str(site_id), PublishedSite.project_id == str(project_id))
        .with_for_update()
    )
    if site is None:
        raise HTTPException(404, "Сайт недоступен")
    site.share_id = None
    site.expires_at = min(site.expires_at, utcnow()) if site.expires_at else utcnow()
    db.execute(delete(PublishedSiteVersion).where(PublishedSiteVersion.site_id == site.id))
    db.commit()


@router.get(project_path + "/{site_id}/thumbnail", response_class=Response)
def thumbnail(
    project_id: UUID,
    site_id: UUID,
    version: Annotated[int, Query(ge=1, le=2147483647)],
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
) -> Response:
    """Выдаёт только миниатюру активной текущей версии участнику проекта."""
    project_catalog_access(db, principal, str(project_id))
    row = db.execute(
        select(PublishedSiteVersion.thumbnail, PublishedSite.cover_path)
        .join(PublishedSite, PublishedSite.id == PublishedSiteVersion.site_id)
        .where(
            PublishedSite.project_id == str(project_id),
            PublishedSite.id == str(site_id),
            PublishedSite.version == version,
            PublishedSiteVersion.version == version,
            active_publication(utcnow()),
        )
    ).one_or_none()
    if not row:
        raise HTTPException(404, "Миниатюра недоступна")
    content, name = row
    if not content and name:
        content = legacy_thumbnail(db, str(site_id), version, name)
    if not content:
        raise HTTPException(404, "Миниатюра недоступна")
    return Response(content, media_type="image/webp")
