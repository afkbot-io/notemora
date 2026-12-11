"""Порядок обсуждений учитывает новые ответы и сохраняется между страницами."""

from datetime import timedelta
from uuid import UUID

from review_platform.models import Comment, Thread, User
from review_platform.time import utcnow
from sqlalchemy import select
from sqlalchemy.orm import Session

from .conftest import new_comment


def test_newest_active_message_orders_threads_and_cursor(api, project):
    client, app = api
    url = f"/api/v1/projects/{project['id']}/threads"
    now = utcnow()
    sample = new_comment()
    ids = [str(UUID(int=number)) for number in range(1, 104)]
    with Session(app.state.engine) as db, db.begin():
        author = db.scalar(select(User.id))
        for index, key in enumerate(ids):
            created = now - timedelta(minutes=len(ids) - index)
            db.add(
                Thread(
                    id=key,
                    project_id=project["id"],
                    surface="app",
                    page_key=str(index),
                    anchor_digest=str(index),
                    context=sample["context"],
                    anchor=sample["anchor"],
                    created_at=created,
                )
            )
        db.flush()
        for index, key in enumerate(ids):
            db.add(
                Comment(
                    thread_id=key,
                    user_id=author,
                    body="Комментарий",
                    created_at=now - timedelta(minutes=max(1, len(ids) - index - 1)),
                    expires_at=now + timedelta(days=1),
                )
            )
        db.add(
            Comment(
                thread_id=ids[0],
                user_id=author,
                body="Недавний ответ",
                created_at=now,
                expires_at=now + timedelta(days=1),
            )
        )
        db.add(
            Comment(
                thread_id=ids[1],
                user_id=author,
                body="Истёкший ответ",
                created_at=now + timedelta(seconds=1),
                expires_at=now - timedelta(seconds=1),
            )
        )

    expected = [ids[0], *reversed(ids[1:])]
    response = client.get(url)
    assert response.status_code == 200
    first = response.json()
    assert [row["id"] for row in first["threads"]] == expected[:100]
    assert first["nextCursor"] == expected[99]
    second = client.get(url, params={"cursor": first["nextCursor"]}).json()
    assert [row["id"] for row in second["threads"]] == expected[100:]
    assert second["nextCursor"] is None
