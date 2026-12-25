"""Уведомления кабинета с проверкой текущего доступа к проекту."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import exists, func, or_, select, true, update
from sqlalchemy.orm import Session

from .auth import Principal, authenticate, cabinet, db_session, require_scope
from .group_access import effective_memberships
from .models import Comment, Project, PublishedSite, ReviewNotification, Thread
from .site_versions import comparison_site_id
from .text_search import search_pattern, search_text
from .time import utcnow

WORK_PAGE_SIZE = 50
PREVIEW_LENGTH = 180

router = APIRouter(prefix="/api/notifications")


def visible_notifications(principal: Principal, project_id: UUID | None = None):
    """Отбирает события по доступным проектам до группировки и подсчёта."""
    notification = ReviewNotification
    query = (
        select(notification, Thread, Project.name)
        .join(Thread, Thread.id == notification.thread_id)
        .join(Project, Project.id == Thread.project_id)
        .where(
            notification.user_id == principal.user.id,
            exists().where(
                Comment.thread_id == Thread.id,
                Comment.expires_at > utcnow(),
                or_(notification.comment_id.is_(None), notification.comment_id == Comment.id),
            ),
        )
    )
    if project_id is not None:
        query = query.where(Thread.project_id == str(project_id))
    if principal.limits_projects:
        query = query.where(Thread.project_id.in_(principal.credential.project_ids))
    if not principal.user.owner:
        memberships = effective_memberships.c
        query = query.where(
            exists().where(
                memberships.project_id == Thread.project_id,
                memberships.user_id == principal.user.id,
            )
        )
    return query


@router.get("")
def notifications(
    project_id: Annotated[UUID | None, Query(alias="projectId")] = None,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    query = visible_notifications(principal, project_id)
    return [
        {
            "id": notification.id,
            "kind": notification.kind,
            "createdAt": notification.created_at,
            "readAt": notification.read_at,
            "projectId": thread.project_id,
            "projectName": name,
            "threadId": thread.id,
            "reviewId": thread.review_id,
            "title": thread.anchor.get("label") or thread.context["pageTitle"],
        }
        for notification, thread, name in db.execute(
            query.order_by(
                ReviewNotification.created_at.desc(), ReviewNotification.id.desc()
            ).limit(50)
        )
    ]


@router.post("/{notification_id}/read", status_code=204)
def read_notification(
    notification_id: UUID,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    matching = (
        visible_notifications(principal)
        .where(
            ReviewNotification.id == str(notification_id),
        )
        .with_only_columns(ReviewNotification.id)
    )
    changed = db.scalar(
        update(ReviewNotification)
        .where(ReviewNotification.id.in_(matching))
        .values(read_at=utcnow())
        .returning(ReviewNotification.id)
    )
    if not changed:
        raise HTTPException(404, "Уведомление недоступно")
    db.commit()
    return Response(status_code=204)


@router.get("/work")
def my_work(
    project_id: Annotated[UUID | None, Query(alias="projectId")] = None,
    category: Literal["all", "assigned", "participated", "mentioned", "unread", "owned"] = "all",
    search: str = Query(default="", max_length=200, pattern=r"^[^\x00]*$"),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """По одной строке на доступное обсуждение с живыми сообщениями."""
    require_scope(principal, "comments:read")
    if principal.credential.kind == "widget":
        raise HTTPException(403, "Личная очередь доступна в кабинете и через персональный токен")
    user_id = principal.user.id
    now = utcnow()
    events = (
        visible_notifications(principal, project_id)
        .with_only_columns(
            ReviewNotification.thread_id.label("thread_id"),
            func.count().filter(ReviewNotification.read_at.is_(None)).label("unread"),
            func.bool_or(ReviewNotification.kind == "mention").label("mentioned"),
            func.max(ReviewNotification.created_at).label("last_event"),
        )
        .group_by(ReviewNotification.thread_id)
        .subquery()
    )
    live = (
        select(Comment)
        .where(Comment.thread_id == Thread.id, Comment.expires_at > now)
        .correlate(Thread)
    )
    # Одна выборка обеспечивает совпадение даты и текста даже при равных датах.
    last = (
        live.with_only_columns(Comment.created_at, Comment.body)
        .order_by(Comment.created_at.desc(), Comment.id.desc())
        .limit(1)
        .lateral()
    )
    participated = live.where(Comment.user_id == user_id).exists()
    owned = exists().where(
        Thread.surface == "site",
        PublishedSite.id == Thread.context["siteId"].as_string(),
        PublishedSite.project_id == Thread.project_id,
        PublishedSite.owner_id == user_id,
    )
    assigned = Thread.assignee_id == user_id
    latest = func.greatest(last.c.created_at, events.c.last_event)
    query = (
        select(
            Thread.id.label("threadId"),
            Thread.project_id.label("projectId"),
            Project.name.label("projectName"),
            func.coalesce(
                func.nullif(Thread.anchor["label"].as_string(), ""),
                Thread.context["pageTitle"].as_string(),
            ).label("title"),
            Thread.context["siteName"].as_string().label("siteName"),
            Thread.site_version.label("siteVersion"),
            comparison_site_id(now).label("comparisonSiteId"),
            Thread.context["sitePath"].as_string().label("sitePath"),
            Thread.review_id.label("reviewId"),
            func.coalesce(assigned, False).label("assigned"),
            owned.label("owned"),
            func.left(last.c.body, PREVIEW_LENGTH).label("preview"),
            participated.label("participated"),
            func.coalesce(events.c.mentioned, False).label("mentioned"),
            func.coalesce(events.c.unread, 0).label("unread"),
            latest.label("latest"),
        )
        .select_from(Thread)
        .join(Project, Project.id == Thread.project_id)
        .join(last, true())
        .outerjoin(events, events.c.thread_id == Thread.id)
    )
    if not principal.user.owner:
        memberships = effective_memberships.c
        query = query.where(
            exists().where(
                memberships.project_id == Thread.project_id, memberships.user_id == user_id
            )
        )
    if search := search.strip():
        pattern = search_pattern(search)
        query = query.where(
            or_(
                search_text(Project.name, pattern),
                search_text(Thread.anchor["label"].as_string(), pattern),
                search_text(Thread.context["pageTitle"].as_string(), pattern),
                search_text(Thread.context["siteName"].as_string(), pattern),
                live.where(search_text(Comment.body, pattern)).exists(),
            )
        )
    if principal.limits_projects:
        query = query.where(Thread.project_id.in_(principal.credential.project_ids))
    if project_id:
        query = query.where(Thread.project_id == str(project_id))
    query = query.where(
        {
            "owned": owned,
            "all": or_(owned, assigned, participated, events.c.thread_id.is_not(None)),
            "assigned": assigned,
            "participated": participated,
            "mentioned": events.c.mentioned,
            "unread": events.c.unread > 0,
        }[category]
    )
    rows = (
        db.execute(
            query.order_by(latest.desc(), Thread.id.desc()).offset(offset).limit(WORK_PAGE_SIZE + 1)
        )
        .mappings()
        .all()
    )
    return {
        "nextOffset": offset + WORK_PAGE_SIZE if len(rows) > WORK_PAGE_SIZE else None,
        "items": [dict(row) for row in rows[:WORK_PAGE_SIZE]],
    }


@router.post("/work/{thread_id}/read", status_code=204)
def read_work(
    thread_id: UUID, principal: Principal = Depends(cabinet), db: Session = Depends(db_session)
):
    matching = (
        visible_notifications(principal)
        .where(Thread.id == str(thread_id), ReviewNotification.read_at.is_(None))
        .with_only_columns(ReviewNotification.id)
    )
    db.execute(
        update(ReviewNotification)
        .where(ReviewNotification.id.in_(matching))
        .values(read_at=utcnow())
    )
    db.commit()
    return Response(status_code=204)
