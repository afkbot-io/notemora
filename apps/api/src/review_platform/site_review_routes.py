"""Проверки сайта, история и закрытие."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .auth import Principal, cabinet, db_session, project_role, require_project_team
from .models import Comment, PublishedSite, SiteReview, Thread
from .sites import cabinet_site_url
from .time import utcnow

REVIEW_PAGE_SIZE = 100

router = APIRouter(prefix="/api/v1/projects/{project_id}/reviews")


class ReviewName(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


def review_json(request: Request, review: SiteReview, site: PublishedSite) -> dict:
    return {
        "id": review.id,
        "name": review.name,
        "siteId": site.id,
        "siteName": site.name,
        "siteUrl": (
            cabinet_site_url(request.app.state.settings, site.id) if site.active() else None
        ),
        "siteVersion": site.version,
        "startedVersion": review.started_version,
        "createdAt": review.created_at,
        "closedAt": review.closed_at,
    }


def project_reviews(project_id: UUID):
    return (
        select(SiteReview, PublishedSite)
        .join(PublishedSite, PublishedSite.id == SiteReview.site_id)
        .where(PublishedSite.project_id == str(project_id))
    )


def review_row(db: Session, project_id: UUID, review_id: UUID, *, lock: bool = False):
    query = project_reviews(project_id).where(SiteReview.id == str(review_id))
    if lock:
        query = query.with_for_update(of=SiteReview)
    row = db.execute(query).one_or_none()
    if row is None:
        raise HTTPException(404, "Проверка недоступна")
    return row


@router.get("")
def reviews(
    project_id: UUID,
    request: Request,
    site_id: UUID | None = Query(default=None, alias="siteId"),
    archived: bool | None = None,
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project_role(db, principal, str(project_id))
    query = project_reviews(project_id)
    if site_id:
        query = query.where(SiteReview.site_id == str(site_id))
    if archived is not None:
        query = query.where(
            SiteReview.closed_at.is_not(None) if archived else SiteReview.closed_at.is_(None)
        )
    activity = (
        select(func.max(Comment.created_at))
        .join(Thread, Thread.id == Comment.thread_id)
        .where(Thread.review_id == SiteReview.id, Comment.expires_at > utcnow())
        .scalar_subquery()
    )
    rows = db.execute(
        query.order_by(
            func.greatest(
                activity, SiteReview.updated_at, SiteReview.closed_at, SiteReview.created_at
            ).desc(),
            SiteReview.id.desc(),
        )
        .offset(offset)
        .limit(REVIEW_PAGE_SIZE + 1)
    ).all()
    return {
        "items": [review_json(request, review, site) for review, site in rows[:REVIEW_PAGE_SIZE]],
        "nextOffset": offset + REVIEW_PAGE_SIZE if len(rows) > REVIEW_PAGE_SIZE else None,
    }


@router.get("/{review_id}")
def get_review(
    project_id: UUID,
    review_id: UUID,
    request: Request,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    project_role(db, principal, str(project_id))
    return review_json(request, *review_row(db, project_id, review_id))


@router.patch("/{review_id}")
def rename_review(
    project_id: UUID,
    review_id: UUID,
    body: ReviewName,
    request: Request,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    require_project_team(project_role(db, principal, str(project_id)))
    review, site = review_row(db, project_id, review_id, lock=True)
    review.name = body.name
    result = review_json(request, review, site)
    db.commit()
    return result


@router.post("/{review_id}/close")
def close_review(
    project_id: UUID,
    review_id: UUID,
    request: Request,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    require_project_team(project_role(db, principal, str(project_id)))
    review, site = review_row(db, project_id, review_id, lock=True)
    review.closed_at = review.closed_at or utcnow()
    result = review_json(request, review, site)
    db.commit()
    return result
