"""Выборка доступных обсуждений с пагинацией по последнему живому сообщению."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import exists, or_, select, true, tuple_
from sqlalchemy.orm import Session

from .auth import Principal
from .models import Comment, PublishedSite, SiteReview, Thread, User
from .reviews import visible_thread
from .text_search import search_pattern, search_text

THREAD_PAGE_SIZE = 100


def thread_page(
    db: Session,
    principal: Principal,
    project_id: str,
    now: datetime,
    *,
    surface: str | None,
    search: str,
    page_key: str | None,
    site_id: UUID | None,
    site_version: int | None,
    review_id: UUID | None,
    archived: bool,
    assignee: UUID | Literal["me", "unassigned"] | None,
    status: Literal["open", "fixed", "confirmed"] | None,
    cursor: UUID | None,
) -> tuple[list[Thread], str | None]:
    """Возвращает одну страницу и курсор только при наличии следующей строки."""
    activity = (
        select(Comment.created_at.label("latest"))
        .where(Comment.thread_id == Thread.id, Comment.expires_at > now)
        .order_by(Comment.created_at.desc())
        .limit(1)
        .lateral()
    )
    query = (
        select(Thread)
        .join(activity, true())
        .where(Thread.project_id == project_id, visible_thread(principal))
        .order_by(activity.c.latest.desc(), Thread.id.desc())
    )
    if status:
        query = query.where(
            exists().where(
                Comment.thread_id == Thread.id, Comment.expires_at > now, Comment.status == status
            )
        )
    if surface:
        if surface not in {"app", "storybook", "site"}:
            raise HTTPException(422, "Неизвестная поверхность")
        query = query.where(Thread.surface == surface)
    if page_key:
        query = query.where(Thread.page_key == page_key)
    if site_id:
        query = query.where(Thread.context["siteId"].as_string() == str(site_id))
    if site_version is not None:
        if not site_id:
            raise HTTPException(422, "Для версии укажите siteId")
        query = query.where(Thread.surface == "site", Thread.site_version == site_version)
    closed_review = exists().where(
        SiteReview.id == Thread.review_id, SiteReview.closed_at.is_not(None)
    )
    if principal.credential.kind == "widget":
        query = query.where(~closed_review)
    elif review_id:
        query = query.where(Thread.review_id == str(review_id))
    else:
        query = query.where(closed_review if archived else ~closed_review)
    if assignee == "unassigned":
        query = query.where(Thread.assignee_id.is_(None))
    elif assignee is not None:
        user_id = principal.user.id if assignee == "me" else str(assignee)
        query = query.where(Thread.assignee_id == user_id)
    if search := search.strip():
        pattern = search_pattern(search)
        query = query.where(
            or_(
                search_text(Thread.context["pageTitle"].as_string(), pattern),
                search_text(Thread.context["siteName"].as_string(), pattern),
                search_text(Thread.page_key, pattern),
                search_text(Thread.anchor["label"].as_string(), pattern),
                exists().where(
                    PublishedSite.project_id == project_id,
                    PublishedSite.id == Thread.context["siteId"].as_string(),
                    search_text(PublishedSite.name, pattern),
                ),
                exists().where(
                    Comment.thread_id == Thread.id,
                    Comment.expires_at > now,
                    or_(
                        search_text(Comment.body, pattern),
                        exists().where(User.id == Comment.user_id, search_text(User.name, pattern)),
                    ),
                ),
            )
        )
    if cursor:
        cursor_activity = db.scalar(
            query.with_only_columns(activity.c.latest)
            .where(Thread.id == str(cursor))
            .order_by(None)
        )
        if cursor_activity is None:
            raise HTTPException(422, "Список обсуждений изменился. Обновите его.")
        query = query.where(tuple_(activity.c.latest, Thread.id) < (cursor_activity, str(cursor)))
    rows = list(db.scalars(query.limit(THREAD_PAGE_SIZE + 1)))
    page = rows[:THREAD_PAGE_SIZE]
    return page, page[-1].id if len(rows) > THREAD_PAGE_SIZE else None
