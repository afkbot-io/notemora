"""Правила доступности сборок для каталога и изолированного просмотра."""

from datetime import datetime, timedelta
from pathlib import Path

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .config import Settings
from .models import PublishedSite, PublishedSiteVersion, Thread
from .site_quotas import history_live


def sdk_source(settings: Settings, name: str) -> Path:
    dist = settings.web_dist
    source = dist / "sdk" / name
    return source if source.is_file() else dist.parent / "public" / "sdk" / name


def version_deadline(site: PublishedSite, build: PublishedSiteVersion) -> datetime | None:
    if build.version == site.version or not build.retention_days:
        return site.expires_at
    deadline = build.published_at + timedelta(days=build.retention_days)
    return min(deadline, site.expires_at) if site.expires_at else deadline


def available_versions(
    db: Session, site: PublishedSite, now: datetime, *, versions: tuple[int, ...] = ()
) -> list[PublishedSiteVersion]:
    """Ограничивает выборку в БД, если известны номера нужных сборок."""
    filters = [PublishedSiteVersion.version.in_(versions)] if versions else []
    return list(
        db.scalars(
            select(PublishedSiteVersion)
            .where(
                PublishedSiteVersion.site_id == site.id,
                *filters,
                or_(
                    PublishedSiteVersion.version == site.version,
                    history_live(now),
                ),
            )
            .order_by(PublishedSiteVersion.version.desc())
        )
    )


def comparison_site_id(now: datetime):
    """Связывает обсуждение с действующим сайтом, если предыдущая сборка ещё доступна."""
    return (
        select(PublishedSite.id)
        .join(PublishedSiteVersion, PublishedSiteVersion.site_id == PublishedSite.id)
        .where(
            Thread.surface == "site",
            Thread.site_version > 1,
            PublishedSite.id == Thread.context["siteId"].as_string(),
            PublishedSite.project_id == Thread.project_id,
            PublishedSite.version >= Thread.site_version,
            or_(PublishedSite.expires_at.is_(None), PublishedSite.expires_at > now),
            PublishedSiteVersion.version == Thread.site_version - 1,
            history_live(now),
        )
        .correlate(Thread)
        .scalar_subquery()
    )
