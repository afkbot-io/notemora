"""Транзакционные обсуждения, вложения, повторы отправки и TTL каждого сообщения."""

import json
from datetime import timedelta
from urllib.parse import urlsplit, urlunsplit

from fastapi import HTTPException
from sqlalchemy import and_, delete, exists, or_, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .auth import TTL, Principal, digest, project_role, require_project_team
from .group_access import effective_role
from .models import (
    Attachment,
    Comment,
    Operation,
    ProjectOrigin,
    PublishedSite,
    ReviewNotification,
    SiteReview,
    Thread,
    User,
    identifier,
)
from .review_schemas import CreateThread, Reply
from .roles import can_manage_project
from .site_documents import stored_site_path
from .sites import SITE_TTL, active_publication, purge_sites
from .storage import Storage
from .time import utcnow


def attachment_json(row: Attachment) -> dict:
    return {
        "id": row.id,
        "width": row.width,
        "height": row.height,
        "size": row.size,
        "contentType": "image/webp",
        "context": row.context,
    }


def threads_json(db: Session, threads: list[Thread], principal: Principal, role: str) -> list[dict]:
    """Собирает активные сообщения, снимки и ответственных пакетно для всей страницы."""
    if not threads:
        return []
    rows = list(
        db.execute(
            select(Comment, User.name)
            .join(User, User.id == Comment.user_id)
            .where(
                Comment.thread_id.in_([thread.id for thread in threads]),
                Comment.expires_at > utcnow(),
            )
            .order_by(Comment.created_at, Comment.id)
        )
    )
    files = (
        db.scalars(
            select(Attachment).where(
                Attachment.comment_id.in_([row.id for row, _ in rows]), Attachment.state == "linked"
            )
        )
        if rows
        else []
    )
    by_comment: dict[str, list[dict]] = {}
    for file in files:
        by_comment.setdefault(file.comment_id, []).append(attachment_json(file))
    by_thread: dict[str, list[dict]] = {}
    assignee_ids = {thread.assignee_id for thread in threads if thread.assignee_id}
    assignees = (
        {
            user_id: name
            for user_id, name in db.execute(
                select(User.id, User.name).where(User.id.in_(assignee_ids))
            )
        }
        if assignee_ids
        else {}
    )
    can_write = principal.cookie or "comments:write" in principal.credential.scopes
    can_moderate = can_manage_project(role)
    review_ids = {thread.review_id for thread in threads if thread.review_id}
    closed = (
        set(
            db.scalars(
                select(SiteReview.id).where(
                    SiteReview.id.in_(review_ids), SiteReview.closed_at.is_not(None)
                )
            )
        )
        if review_ids
        else set()
    )
    for row, name in rows:
        by_thread.setdefault(row.thread_id, []).append(
            {
                "id": row.id,
                "body": row.body,
                "parentCommentId": row.parent_comment_id,
                "status": row.status,
                "author": {"id": row.user_id, "name": name},
                "createdAt": row.created_at,
                "expiresAt": row.expires_at,
                "canDelete": can_write and (row.user_id == principal.user.id or can_moderate),
                "canSetStatus": can_write and can_moderate,
                "captureState": row.capture_state,
                "siteVersion": row.site_version,
                "attachments": by_comment.get(row.id, []),
            }
        )
    return [
        {
            "id": thread.id,
            "reviewId": thread.review_id,
            "reviewClosed": thread.review_id in closed,
            "siteVersion": thread.site_version,
            "context": thread.context,
            "anchor": thread.anchor,
            "assignee": (
                {"id": thread.assignee_id, "name": assignees[thread.assignee_id]}
                if thread.assignee_id in assignees
                else None
            ),
            "comments": by_thread.get(thread.id, []),
        }
        for thread in threads
    ]


def thread_json(db: Session, thread: Thread, principal: Principal, role: str) -> dict:
    """Возвращает одно обсуждение; истёкшие сообщения скрыты до физической очистки."""
    return threads_json(db, [thread], principal, role)[0]


def visible_thread(principal: Principal):
    """Встроенный виджет видит только своё окружение внутри проекта."""
    if principal.credential.site_id is not None:
        return and_(
            Thread.surface == "site",
            Thread.context["siteId"].as_string() == principal.credential.site_id,
            Thread.site_version == principal.credential.site_version,
        )
    if principal.credential.kind == "widget":
        return Thread.surface != "site"
    return true()


def safe_context(db: Session, project_id: str, context: dict, principal: Principal) -> dict:
    """Проверяет origin проекта, сохраняя адрес перехода только для sandbox."""
    value = context.get("url", "")
    site_id = principal.credential.site_id
    path = context.pop("sitePath", None)
    if site_id:
        context = {**context, "siteId": site_id}
        if path is not None:
            route = stored_site_path(path)
            if route is None:
                raise HTTPException(422, "Адрес раздела сайта недействителен")
            context["sitePath"] = route
            context["pageKey"] = route if len(route) <= 300 else "site:" + digest(route)
    if value:
        parts = urlsplit(value)
        origin = f"{parts.scheme}://{parts.netloc}"
        allowed = (
            origin == principal.credential.origin
            if site_id
            else db.get(ProjectOrigin, (project_id, origin)) is not None
        )
        if parts.username or parts.password or not allowed:
            raise HTTPException(422, "Адрес страницы не относится к проекту")
        context = {**context, "url": urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))}
    return context


def open_site_review(db: Session, site: PublishedSite, site_version: int) -> SiteReview:
    review = db.scalar(
        select(SiteReview)
        .where(SiteReview.site_id == site.id, SiteReview.closed_at.is_(None))
        .with_for_update()
    )
    if review is None:
        review = SiteReview(site_id=site.id, name=site.name, started_version=site_version)
        db.add(review)
        db.flush()
    return review


def require_open_review(db: Session, review_id: str | None) -> None:
    if review_id is not None:
        review = db.get(SiteReview, review_id, with_for_update=True)
        if review and review.closed_at:
            raise HTTPException(409, "Проверка закрыта")


def _reserve_message(
    db: Session, project_id: str, principal: Principal, request_id: str, fingerprint: str
) -> Operation | Thread:
    """Резервирует отправку либо возвращает доступную ветку исходной операции."""
    inserted = db.scalar(
        insert(Operation)
        .values(
            project_id=project_id,
            user_id=principal.user.id,
            request_id=request_id,
            fingerprint=fingerprint,
            expires_at=utcnow() + TTL,
        )
        .on_conflict_do_nothing()
        .returning(Operation)
    )
    if inserted is None:
        operation = db.scalar(
            select(Operation)
            .where(
                Operation.project_id == project_id,
                Operation.user_id == principal.user.id,
                Operation.request_id == request_id,
            )
            .with_for_update()
        )
        if operation is None or operation.fingerprint != fingerprint:
            raise HTTPException(409, "Этот запрос уже использован для другого сообщения")
        comment = db.get(Comment, operation.comment_id) if operation.comment_id else None
        if comment is None or comment.expires_at <= utcnow():
            raise HTTPException(409, "Ранее отправленное сообщение удалено или истекло")
        thread = db.scalar(
            select(Thread).where(Thread.id == comment.thread_id, visible_thread(principal))
        )
        if thread is None:
            raise HTTPException(404, "Обсуждение недоступно")
        return thread
    return inserted


def _reply_target(
    db: Session, project_id: str, principal: Principal, thread_id: str, parent_id: str | None
) -> tuple[Thread, Comment | None]:
    """Блокирует существующую ветку и проверяет родителя прямого ответа."""
    parent = None
    query = select(Thread).where(
        Thread.id == thread_id, Thread.project_id == project_id, visible_thread(principal)
    )
    thread = db.scalar(query)
    if thread is None:
        raise HTTPException(404, "Обсуждение недоступно")
    require_open_review(db, thread.review_id)
    thread = db.scalar(query.with_for_update())
    if thread is None or not db.scalar(
        select(exists().where(Comment.thread_id == thread.id, Comment.expires_at > utcnow()))
    ):
        raise HTTPException(404, "Обсуждение недоступно")
    if parent_id is not None:
        parent = db.scalar(
            select(Comment)
            .where(
                Comment.id == parent_id,
                Comment.thread_id == thread.id,
                Comment.expires_at > utcnow(),
            )
            .with_for_update()
        )
        if parent is None:
            raise HTTPException(404, "Комментарий для ответа недоступен")
        if parent.parent_comment_id is not None:
            raise HTTPException(422, "Ответить можно на комментарий верхнего уровня")
    return thread, parent


def _start_thread(db: Session, project_id: str, principal: Principal, data: dict) -> Thread:
    """Проверяет контекст и атомарно находит либо создаёт ветку блока."""
    site_id = principal.credential.site_id
    site_version = principal.credential.site_version
    context = safe_context(db, project_id, data["context"], principal)
    if (context["surface"] == "site") != bool(site_id):
        raise HTTPException(422, "Контекст сайта должен быть создан его виджетом")
    review = None
    if site_id:
        site = db.scalar(
            select(PublishedSite)
            .where(
                PublishedSite.id == site_id,
                PublishedSite.project_id == project_id,
                active_publication(utcnow()),
            )
            .with_for_update()
        )
        if site is None or site_version is None:
            raise HTTPException(404, "Сайт недоступен")
        review = open_site_review(db, site, site_version)
        context.update(
            siteName=site.name,
            build=f"v{site_version}",
            url=context["url"] or principal.credential.origin + "/",
        )
    anchor = data["anchor"]
    anchor_key = anchor["key"]
    anchor_digest = digest(f"{site_id}\0{anchor_key}" if site_id else anchor_key)
    selected_thread = None
    if review is not None:
        selected_thread = db.scalar(
            select(Thread)
            .where(
                Thread.review_id == review.id,
                Thread.site_version == site_version,
                Thread.page_key == context["pageKey"],
                Thread.anchor_digest == anchor_digest,
            )
            .with_for_update()
        )
        anchor_scope = review.id if site_version == 1 else f"{review.id}\0{site_version}"
        anchor_digest = digest(f"{anchor_scope}\0{anchor_key}")
    values = dict(
        id=identifier(),
        project_id=project_id,
        surface=context["surface"],
        page_key=context["pageKey"],
        anchor_digest=anchor_digest,
        review_id=review.id if review else None,
        site_version=site_version,
        context=context,
        anchor=anchor,
    )
    thread = selected_thread or db.scalar(
        insert(Thread)
        .values(**values)
        .on_conflict_do_update(
            index_elements=[
                Thread.project_id,
                Thread.surface,
                Thread.page_key,
                Thread.anchor_digest,
            ],
            set_={"id": Thread.id},
        )
        .returning(Thread)
    )
    return thread


def _lock_attachments(
    db: Session, principal: Principal, thread: Thread, payload: CreateThread | Reply
) -> list[Attachment]:
    """Блокирует снимки в общем порядке и проверяет принадлежность до привязки."""
    ids = {str(item) for item in payload.attachment_ids}
    if not ids:
        if payload.capture_state == "captured":
            raise HTTPException(422, "Состояние captured требует снимок")
        return []
    files = list(
        db.scalars(
            select(Attachment)
            .where(
                Attachment.id.in_(ids),
                Attachment.project_id == thread.project_id,
                Attachment.user_id == principal.user.id,
                Attachment.state == "uploaded",
                Attachment.created_at >= utcnow() - timedelta(hours=1),
            )
            .order_by(Attachment.id)
            .with_for_update()
        )
    )
    if len(files) != len(ids):
        raise HTTPException(422, "Снимок недоступен или уже прикреплён")
    for row in files:
        site_id = row.context.get("siteId")
        version = row.context.get("siteVersion")
        if principal.credential.site_id is not None and site_id != principal.credential.site_id:
            raise HTTPException(422, "Снимок недоступен или уже прикреплён")
        if site_id is not None and (
            site_id != thread.context.get("siteId") or version != thread.site_version
        ):
            raise HTTPException(422, "Снимок недоступен или уже прикреплён")
    return files


def _notify(
    db: Session,
    principal: Principal,
    thread: Thread,
    comment: Comment,
    parent: Comment | None,
    mention: str | None,
) -> None:
    """Проверяет упоминание и объединяет получателей одного уведомления."""
    project_id = thread.project_id
    if mention:
        require_project_team(project_role(db, principal, project_id))
        target = db.get(User, mention)
        if not target or not target.active or not effective_role(db, project_id, mention):
            raise HTTPException(422, "Участник недоступен")
    recipients = {thread.assignee_id, parent.user_id if parent else None, mention}
    for recipient in recipients - {None, principal.user.id}:
        db.add(
            ReviewNotification(
                user_id=recipient,
                thread_id=thread.id,
                comment_id=comment.id,
                kind="mention" if recipient == mention else "comment",
            )
        )


def add_message(
    db: Session,
    project_id: str,
    principal: Principal,
    payload: CreateThread | Reply,
    thread_id: str | None = None,
) -> Thread:
    """Сохраняет сообщение один раз. Повтор удалённого/истёкшего сообщения даёт 409."""
    data = payload.model_dump(mode="json", by_alias=True)
    if "context" in data and data["context"].get("sitePath") is None:
        data["context"].pop("sitePath", None)
    site_id = principal.credential.site_id
    mention = data.get("mentionId")
    if mention is None:
        data.pop("mentionId", None)
    parent_id = data.get("parentCommentId")
    if parent_id is None:
        # Старые запросы без родителя должны сохранить тот же отпечаток.
        data.pop("parentCommentId", None)
    intent = {"thread": thread_id, "payload": data}
    if site_id:
        intent["site"] = site_id
    fingerprint = digest(json.dumps(intent, sort_keys=True, ensure_ascii=False))
    operation = _reserve_message(db, project_id, principal, str(payload.request_id), fingerprint)
    if isinstance(operation, Thread):
        return operation
    if thread_id:
        thread, parent = _reply_target(db, project_id, principal, thread_id, parent_id)
    else:
        if not isinstance(payload, CreateThread):
            raise HTTPException(422, "Нужен контекст блока")
        thread = _start_thread(db, project_id, principal, data)
        parent = None
    files = _lock_attachments(db, principal, thread, payload)
    comment = Comment(
        thread_id=thread.id,
        user_id=principal.user.id,
        body=payload.body,
        parent_comment_id=parent_id,
        capture_state=payload.capture_state,
        site_version=thread.site_version,
        expires_at=utcnow() + (SITE_TTL if thread.review_id else TTL),
    )
    db.add(comment)
    db.flush()
    for row in files:
        row.state = "linked"
        row.comment_id = comment.id
    _notify(db, principal, thread, comment, parent, mention)
    operation.comment_id = comment.id
    operation.expires_at = comment.expires_at
    db.commit()
    return thread


def purge_expired(db: Session, storage: Storage) -> dict[str, int]:
    """Удаляет до 500 вложений за запуск; не затрагивает активные сообщения."""
    now = utcnow()
    expired_message = select(Comment.id).where(Comment.expires_at <= now)
    candidates = db.scalars(
        select(Attachment)
        .where(
            or_(
                Attachment.project_id.is_(None),
                Attachment.state == "deleted",
                Attachment.comment_id.in_(expired_message),
                (Attachment.state == "uploaded")
                & (Attachment.created_at < now - timedelta(hours=1)),
            )
        )
        .limit(500)
        .with_for_update(skip_locked=True)
    )
    count = 0
    for row in candidates:
        storage.delete(row.id)
        db.delete(row)
        count += 1
    # Сначала удаляем связанные файлы; большие очереди сохраняют строки для следующей пачки.
    has_files = exists().where(Attachment.comment_id == Comment.id)
    deleted = db.execute(delete(Comment).where(Comment.expires_at <= now, ~has_files)).rowcount
    # Пишущая транзакция владеет строкой блока. Не ждём её и повторно проверяем
    # отсутствие сообщений после захвата блокировки: новый ответ не удалится.
    empty_threads = list(
        db.scalars(
            select(Thread.id)
            .where(~exists().where(Comment.thread_id == Thread.id))
            .limit(500)
            .with_for_update(skip_locked=True)
        )
    )
    if empty_threads:
        db.execute(
            delete(Thread).where(
                Thread.id.in_(empty_threads), ~exists().where(Comment.thread_id == Thread.id)
            )
        )
    db.execute(delete(Operation).where(Operation.expires_at <= now))
    db.commit()
    purge_sites(db)
    return {"attachments": count, "comments": deleted}
