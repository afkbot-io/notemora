"""Квоты чтения и публикации в выбранном проекте."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from .auth import Principal, authenticate, cabinet, db_session, lock_project_access
from .catalog_access import project_catalog_access
from .site_quotas import (
    SiteQuotas,
    active_sites,
    check_capacity,
    project_limits,
    quota_info,
    retire_history,
)

router = APIRouter(prefix="/api/v1/projects/{project_id}")


@router.get("/site-quotas")
def site_quotas(
    project_id: UUID,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Возвращает действующие ограничения и объём файлов без содержимого сборок."""
    scope = str(project_id)
    project_catalog_access(db, principal, scope)
    return quota_info(db, scope, project_limits(db, scope))


@router.put("/site-quotas")
def change_site_quotas(
    project_id: UUID,
    body: SiteQuotas,
    allow_prune: bool = Query(default=False, alias="allowPrune"),
    prune_limit: int | None = Query(default=None, alias="pruneLimit", ge=0),
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    """Обновляет только переданные поля. Удаление доступных сборок требует подтверждения."""
    scope = str(project_id)
    project = lock_project_access(db, principal, scope)
    previous = SiteQuotas.model_validate(project.site_quotas or {})
    limits = previous.model_copy(update=body.model_dump(exclude_unset=True))
    if active_sites(db, scope) > limits.max_sites:
        raise HTTPException(409, "Сначала снимите с публикации лишние сайты.")
    if (previous.version_days, previous.max_versions) != (limits.version_days, limits.max_versions):
        retire_history(db, scope, limits, allow_prune=allow_prune, prune_limit=prune_limit)
    check_capacity(db, scope, limits)
    project.site_quotas = limits.model_dump()
    result = quota_info(db, scope, limits)
    db.commit()
    return result
