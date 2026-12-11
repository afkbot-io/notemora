"""HTTP-контракт для виджета и MCP: обсуждения и закрытые снимки."""

import hashlib
from datetime import timedelta
from typing import Literal
from uuid import UUID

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
from sqlalchemy import exists, func, or_, select, true, tuple_
from sqlalchemy.orm import Session

from .auth import (
    Principal,
    authenticate,
    cabinet,
    db_session,
    project_role,
    require_project_team,
    require_scope,
)
from .group_access import effective_role
from .models import (
    Attachment,
    Comment,
    Project,
    PublishedSite,
    ReviewNotification,
    SiteReview,
    Thread,
    User,
    identifier,
)
from .reviews import (
    add_message,
    attachment_json,
    require_open_review,
    safe_context,
    thread_json,
    threads_json,
    visible_thread,
)
from .roles import can_manage_project
from .schemas import CaptureContext, CommentStatusUpdate, CreateThread, Reply, ThreadAssigneeUpdate
from .storage import MAX_UPLOAD, normalize_image
from .time import utcnow

router = APIRouter(prefix="/api/v1/projects/{project_id}")
UPPER_CYRILLIC = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"


def search_text(column, pattern: str):
    """Поиск по кириллице остаётся регистронезависимым при LC_COLLATE=C."""
    return func.translate(column, UPPER_CYRILLIC, UPPER_CYRILLIC.lower()).ilike(pattern)


@router.get("/session")
def session(
    project_id: str, principal: Principal = Depends(authenticate), db: Session = Depends(db_session)
):
    project_role(db, principal, project_id)
    require_scope(principal, "comments:read")
    return {
        "user": {"id": principal.user.id, "name": principal.user.name},
        "storage": "shared",
        "csrfToken": principal.credential.csrf if principal.cookie else "bearer",
    }


@router.get("/threads")
def threads(
    project_id: str,
    surface: str | None = None,
    search: str = Query(default="", max_length=200, pattern=r"^[^\x00]*$"),
    page_key: str | None = Query(default=None, alias="pageKey", max_length=300),
    site_id: UUID | None = Query(default=None, alias="siteId"),
    review_id: UUID | None = Query(default=None, alias="reviewId"),
    archived: bool = False,
    assignee: UUID | Literal["me", "unassigned"] | None = None,
    cursor: UUID | None = None,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Возвращает до 100 обсуждений с keyset-пагинацией, поиск только по своему проекту."""
    role = project_role(db, principal, project_id)
    require_scope(principal, "comments:read")
    now = utcnow()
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
    if surface:
        if surface not in {"app", "storybook", "site"}:
            raise HTTPException(422, "Неизвестная поверхность")
        query = query.where(Thread.surface == surface)
    if page_key:
        query = query.where(Thread.page_key == page_key)
    if site_id:
        query = query.where(Thread.context["siteId"].as_string() == str(site_id))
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
        pattern = (
            "%" + search.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        )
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
    rows = list(db.scalars(query.limit(101)))
    return {
        "threads": threads_json(db, rows[:100], principal, role),
        "nextCursor": rows[99].id if len(rows) > 100 else None,
    }


@router.get("/threads/{thread_id}")
def get_thread(
    project_id: str,
    thread_id: str,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    role = project_role(db, principal, project_id)
    require_scope(principal, "comments:read")
    row = db.scalar(
        select(Thread).where(
            Thread.id == thread_id, Thread.project_id == project_id, visible_thread(principal)
        )
    )
    if row is None:
        raise HTTPException(404, "Обсуждение недоступно")
    result = thread_json(db, row, principal, role)
    if not result["comments"]:
        raise HTTPException(404, "Обсуждение недоступно")
    return result


@router.patch("/threads/{thread_id}/assignee")
def set_assignee(
    project_id: str,
    thread_id: UUID,
    body: ThreadAssigneeUpdate,
    principal: Principal = Depends(cabinet),
    db: Session = Depends(db_session),
):
    """Назначает активного члена команды из этого проекта или снимает назначение."""
    db.get(Project, project_id, with_for_update=True)
    role = project_role(db, principal, project_id)
    require_project_team(role)
    user_id = str(body.assignee_id) if body.assignee_id else None
    if user_id is not None:
        member_role = effective_role(db, project_id, user_id)
        target = db.get(User, user_id, with_for_update=True, populate_existing=True)
        if not can_manage_project(member_role or "") or not target or not target.active:
            raise HTTPException(422, "Выберите активного члена команды проекта")
    query = select(Thread).where(
        Thread.id == str(thread_id),
        Thread.project_id == project_id,
        exists().where(Comment.thread_id == Thread.id, Comment.expires_at > utcnow()),
    )
    row = db.scalar(query)
    if row is None:
        raise HTTPException(404, "Обсуждение недоступно")
    require_open_review(db, row.review_id)
    row = db.scalar(query.with_for_update())
    if row is None:
        raise HTTPException(404, "Обсуждение недоступно")
    if row.assignee_id != user_id and user_id and user_id != principal.user.id:
        db.add(ReviewNotification(user_id=user_id, thread_id=row.id, kind="assigned"))
    row.assignee_id = user_id
    db.commit()
    return thread_json(db, row, principal, role)


@router.post("/threads", status_code=201)
def create(
    project_id: str,
    body: CreateThread,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    role = project_role(db, principal, project_id)
    require_scope(principal, "comments:write")
    return thread_json(db, add_message(db, project_id, principal, body), principal, role)


@router.post("/threads/{thread_id}/comments", status_code=201)
def reply(
    project_id: str,
    thread_id: str,
    body: Reply,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    role = project_role(db, principal, project_id)
    require_scope(principal, "comments:write")
    return thread_json(db, add_message(db, project_id, principal, body, thread_id), principal, role)


def lock_comment(db: Session, project_id: str, comment_id: str, principal: Principal) -> Comment:
    comment = db.scalar(
        select(Comment)
        .join(Thread)
        .where(
            Comment.id == comment_id,
            Thread.project_id == project_id,
            Comment.expires_at > utcnow(),
            visible_thread(principal),
        )
        .with_for_update(of=Comment)
    )
    if comment is None:
        raise HTTPException(404, "Сообщение недоступно")
    return comment


@router.put("/comments/{comment_id}/status")
def set_comment_status(
    project_id: str,
    comment_id: str,
    body: CommentStatusUpdate,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Меняет отметку под блокировкой строки и не продлевает срок комментария."""
    role = project_role(db, principal, project_id)
    require_scope(principal, "comments:write")
    require_project_team(role)
    source = db.scalar(
        select(Thread)
        .join(Comment)
        .where(Comment.id == comment_id, Thread.project_id == project_id, visible_thread(principal))
    )
    if source is not None:
        require_open_review(db, source.review_id)
    comment = lock_comment(db, project_id, comment_id, principal)
    if body.mark == "fixed":
        if not body.checked:
            comment.status = "open"
        elif comment.status == "open":
            comment.status = "fixed"
    elif body.checked:
        if comment.status == "open":
            raise HTTPException(409, "Сначала отметьте комментарий как исправленный")
        comment.status = "confirmed"
    elif comment.status == "confirmed":
        comment.status = "fixed"
    result = thread_json(db, db.get(Thread, comment.thread_id), principal, role)
    db.commit()
    return result


@router.delete("/comments/{comment_id}", status_code=204)
def remove(
    project_id: str,
    comment_id: str,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Удаление сообщения сразу закрывает доступ к файлам; физическая очистка фоновая."""
    role = project_role(db, principal, project_id)
    require_scope(principal, "comments:write")
    comment = lock_comment(db, project_id, comment_id, principal)
    if comment.user_id != principal.user.id and not can_manage_project(role):
        raise HTTPException(403, "Можно удалить только своё сообщение")
    for attachment in db.scalars(select(Attachment).where(Attachment.comment_id == comment.id)):
        attachment.state = "deleted"
    db.delete(comment)
    db.commit()


@router.post("/attachments", status_code=201)
def upload(
    project_id: str,
    request: Request,
    file: UploadFile = File(),
    context: str = Form(default="{}", max_length=8000),
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Принимает только изображение до 5 МиБ. Неиспользованный upload живёт час."""
    project_role(db, principal, project_id)
    require_scope(principal, "comments:write")
    try:
        metadata = CaptureContext.model_validate_json(context).model_dump(
            mode="json", by_alias=True, exclude_none=True
        )
        metadata = safe_context(db, project_id, metadata, principal)
        if principal.credential.site_id:
            metadata["siteVersion"] = principal.credential.site_version
    except (ValueError, TypeError) as error:
        raise HTTPException(422, "Неверный контекст снимка") from error
    raw = file.file.read(MAX_UPLOAD + 1)
    normalized, width, height = normalize_image(raw)
    row = Attachment(
        id=identifier(),
        project_id=project_id,
        user_id=principal.user.id,
        width=width,
        height=height,
        size=len(normalized),
        checksum=hashlib.sha256(normalized).hexdigest(),
        context=metadata,
    )
    request.app.state.storage.put(row.id, normalized)
    try:
        db.add(row)
        db.commit()
    except Exception:
        request.app.state.storage.delete(row.id)
        raise
    return attachment_json(row)


@router.get("/attachments/{attachment_id}")
def attachment(
    project_id: str,
    attachment_id: str,
    request: Request,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Каждая выдача проверяет проект, scope, статус и срок исходного сообщения."""
    project_role(db, principal, project_id)
    require_scope(principal, "screenshots:read")
    row = db.get(Attachment, attachment_id)
    if row is None or row.project_id != project_id or row.state == "deleted":
        raise HTTPException(404, "Снимок недоступен")
    if row.comment_id:
        visible = db.scalar(
            select(Comment.id)
            .join(Thread)
            .where(
                Comment.id == row.comment_id,
                Comment.expires_at > utcnow(),
                visible_thread(principal),
            )
        )
        if visible is None:
            raise HTTPException(404, "Снимок недоступен")
    elif (
        row.state != "uploaded"
        or row.user_id != principal.user.id
        or (
            principal.credential.kind == "widget"
            and (
                row.context.get("siteId") != principal.credential.site_id
                or row.context.get("siteVersion") != principal.credential.site_version
            )
        )
        or row.created_at < utcnow() - timedelta(hours=1)
    ):
        raise HTTPException(404, "Снимок недоступен")
    try:
        value = request.app.state.storage.get(row.id)
    except FileNotFoundError as error:
        raise HTTPException(404, "Снимок недоступен") from error
    return Response(
        value,
        media_type="image/webp",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )
