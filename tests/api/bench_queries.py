"""Локальная проверка планов на синтетических данных. Запускать явно через pytest -s."""

import json
import os
from statistics import median
from time import perf_counter

import pytest
from review_platform.auth import Principal
from review_platform.models import Credential, Membership, User
from review_platform.notification_routes import my_work
from review_platform.thread_query import thread_page
from review_platform.time import utcnow
from sqlalchemy import event, select, text
from sqlalchemy.orm import Session


@pytest.mark.parametrize("role", ["owner", "guest"])
def test_query_plans(api, project, role):
    """Сравнивает выдачу владельца и гостя на одной форме данных."""
    _, app = api
    with Session(app.state.engine) as db:
        user = db.scalar(select(User).where(User.owner))
        uid = user.id
        pid = project["id"]
        if role == "guest":
            user.owner = False
            db.merge(Membership(project_id=pid, user_id=uid, role="guest"))
        principal = Principal(user, Credential(kind="session"), True)
        db.flush()
        db.execute(
            text("""INSERT INTO threads (id, project_id, surface, page_key, anchor_digest, context,anchor,created_at)
          SELECT md5(i::text), :pid, 'app', 'page-'||i, md5(i::text), '{"pageTitle":"Экран"}', '{"label":"Область"}',now()
          FROM generate_series(1,3000) i"""),
            {"pid": pid},
        )
        if os.getenv("NOTEMORA_TRIAL_INDEX") == "1":
            db.execute(
                text(
                    "CREATE INDEX bench_activity ON comments (thread_id,created_at DESC,id DESC) INCLUDE (expires_at)"
                )
            )
        start = perf_counter()
        db.execute(
            text("""INSERT INTO comments (id,thread_id,user_id,body,capture_state,created_at,expires_at)
          SELECT md5(i::text),md5(((i-1)%3000+1)::text),:uid,case when i%101=0 then 'Проверить Корзину' else 'Другой текст' end,
          'none',now()-i*interval '1 second',now()+interval '1 day' FROM generate_series(1,30000) i"""),
            {"uid": uid},
        )
        print("WRITE", round((perf_counter() - start) * 1000, 2))
        for table in ("threads", "comments"):
            db.execute(text("ANALYZE " + table))
        conn = db.connection()

        def record(conn, cursor, statement, parameters, context, executemany):
            if statement.startswith("SELECT"):
                captured.append((statement, parameters))

        for queue in (True, False):
            for search in ("", "корзину"):
                captured = []
                event.listen(conn, "before_cursor_execute", record)
                try:
                    if queue:
                        results = my_work(None, "all", search, 0, principal, db)["items"]
                    else:
                        results, _ = thread_page(
                            db,
                            principal,
                            pid,
                            utcnow(),
                            surface=None,
                            search=search,
                            page_key=None,
                            site_id=None,
                            site_version=None,
                            review_id=None,
                            archived=False,
                            assignee=None,
                            status=None,
                            cursor=None,
                        )
                finally:
                    event.remove(conn, "before_cursor_execute", record)
                assert len(results) == (50 if queue else 100)
                statement, parameters = captured[-1]
                plans = [
                    conn.exec_driver_sql(
                        "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + statement, parameters
                    ).scalar_one()[0]
                    for _ in range(4)
                ]
                samples = plans[1:]
                print(
                    "PLAN",
                    json.dumps(
                        dict(
                            role=role,
                            queue=queue,
                            search=bool(search),
                            ms=round(median(p["Execution Time"] for p in samples), 2),
                            hits=samples[-1]["Plan"]["Shared Hit Blocks"],
                            plan=samples[-1]["Plan"]["Node Type"],
                        )
                    ),
                )
