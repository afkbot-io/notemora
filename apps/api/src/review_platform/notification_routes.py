"""Уведомления кабинета с проверкой текущего доступа к проекту."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import exists, or_, select, update
from sqlalchemy.orm import Session

from .auth import Principal, cabinet, db_session
from .group_access import effective_memberships
from .models import Comment, Project, ReviewNotification, Thread
from .time import utcnow

router = APIRouter(prefix="/api/notifications")


def visible_notifications(principal: Principal):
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
    query = visible_notifications(principal)
    if project_id is not None:
        query = query.where(Thread.project_id == str(project_id))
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
