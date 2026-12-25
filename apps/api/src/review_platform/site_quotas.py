"""Одна политика для ZIP, списка файлов, чтения и очистки истории проекта."""

from datetime import datetime, timedelta

from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import delete, func, literal, or_, select, tuple_, update
from sqlalchemy.orm import Session

from .models import Project, PublishedSite, PublishedSiteVersion
from .schemas import Wire
from .time import utcnow

MIB = 1024 * 1024
MAX_ARCHIVE_MIB = 64
MAX_ENTRIES = 4096
MAX_JSON_FILES = 512
MAX_JSON_BYTES = 8 * MIB


class SiteQuotas(Wire):
    """Ноль отключает ограничение истории по дням, количеству или общему объёму."""

    max_sites: int = Field(default=10, strict=True, ge=1, le=500)
    max_archive_mib: int = Field(
        default=8, alias="maxArchiveMiB", strict=True, ge=1, le=MAX_ARCHIVE_MIB
    )
    max_file_mib: int = Field(default=8, alias="maxFileMiB", strict=True, ge=1, le=64)
    max_expanded_mib: int = Field(default=24, alias="maxExpandedMiB", strict=True, ge=1, le=128)
    max_entries: int = Field(default=512, strict=True, ge=1, le=MAX_ENTRIES)
    max_storage_mib: int = Field(default=0, alias="maxStorageMiB", strict=True, ge=0, le=102400)
    version_days: int = Field(default=30, strict=True, ge=0, le=3650)
    max_versions: int = Field(default=0, strict=True, ge=0, le=1000)


def project_limits(db: Session, project_id: str, *, lock: bool = False) -> SiteQuotas:
    """При записи повторно читает настройки под блокировкой проекта."""
    project = db.get(Project, project_id, with_for_update=lock, populate_existing=lock)
    if project is None:
        raise HTTPException(404, "Проект недоступен")
    return SiteQuotas.model_validate(project.site_quotas or {})


def history_live(now: datetime):
    """Срок отсчитывается от выпуска. Текущую версию проверяют отдельно."""
    build = PublishedSiteVersion
    return or_(
        build.retention_days == 0,
        build.published_at > now - build.retention_days * literal(timedelta(days=1)),
    )


def active_publication(now: datetime):
    return or_(PublishedSite.expires_at.is_(None), PublishedSite.expires_at > now)


def active_sites(db: Session, project_id: str) -> int:
    return (
        db.scalar(
            select(func.count())
            .select_from(PublishedSite)
            .where(PublishedSite.project_id == project_id, active_publication(utcnow()))
        )
        or 0
    )


def used_bytes(db: Session, project_id: str) -> int:
    """Сумма размеров распакованных файлов доступных сборок, без чтения содержимого."""
    now = utcnow()
    build = PublishedSiteVersion
    return (
        db.scalar(
            select(func.sum(build.size_bytes))
            .join(PublishedSite)
            .where(
                PublishedSite.project_id == project_id,
                active_publication(now),
                or_(build.version == PublishedSite.version, history_live(now)),
            )
        )
        or 0
    )


def check_capacity(db: Session, project_id: str, limits: SiteQuotas, additional: int = 0):
    if (
        limits.max_storage_mib
        and used_bytes(db, project_id) + additional > limits.max_storage_mib * MIB
    ):
        raise HTTPException(
            409, f"Недостаточно места в проекте. Лимит {limits.max_storage_mib} МиБ."
        )


def retire_history(
    db: Session,
    project_id: str,
    limits: SiteQuotas,
    *,
    site_id: str | None = None,
    allow_prune: bool = False,
    prune_limit: int | None = None,
):
    """Сокращает историю атомарно. Увеличение срока не возвращает истёкшие версии."""
    now = utcnow()
    build = PublishedSiteVersion
    site = PublishedSite
    where = [site.project_id == project_id, active_publication(now)]
    if site_id:
        where.append(site.id == site_id)
    expired = [~history_live(now)]
    if limits.version_days:
        expired.append(build.published_at <= now - timedelta(days=limits.version_days))
    if limits.max_versions:
        expired.append(build.version <= site.version - limits.max_versions)
    obsolete = (
        select(build.site_id, build.version)
        .join(site)
        .where(*where, build.version != site.version, or_(*expired))
    )
    if not allow_prune or prune_limit is not None:
        count = db.scalar(
            select(func.count()).select_from(obsolete.where(history_live(now)).subquery())
        )
        if count and (not allow_prune or count > (prune_limit or 0)):
            raise HTTPException(
                409,
                f"Старых сборок к удалению — {count}. Восстановить их в проекте будет нельзя.",
                headers={"X-Notemora-Prune": str(count)},
            )
    db.execute(
        delete(build)
        .where(tuple_(build.site_id, build.version).in_(obsolete))
        .execution_options(synchronize_session=False)
    )
    if not site_id:
        db.execute(
            update(build)
            .where(
                build.site_id.in_(select(site.id).where(*where)),
                build.retention_days != limits.version_days,
            )
            .values(retention_days=limits.version_days)
            .execution_options(synchronize_session=False)
        )


def quota_info(db: Session, project_id: str, limits: SiteQuotas) -> dict:
    return {
        **limits.model_dump(by_alias=True),
        "usedBytes": used_bytes(db, project_id),
        "activeSites": active_sites(db, project_id),
    }
