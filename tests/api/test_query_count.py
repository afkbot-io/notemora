"""Ограничения количества обращений к PostgreSQL для основных операций."""

from .conftest import new_comment
from .sql_capture import capture_sql


def test_thread_list_batches_comments_authors_and_images(api, project):
    client, app = api
    path = f"/api/v1/projects/{project['id']}/threads"
    for index in range(10):
        body = new_comment()
        body["anchor"]["key"] = "block-" + str(index)
        client.post(path, json=body)
    with capture_sql(app.state.engine) as statements:
        result = client.get(path)
        assert len(result.json()["threads"]) == 10
        assert len(statements) <= 8


def test_project_list_batches_membership_and_origins(api):
    client, app = api
    for index in range(12):
        created = client.post(
            "/api/projects",
            json={
                "name": f"Проект {index:02}",
                "origins": [f"https://preview{index}.example.test", "https://example.test"],
            },
        )
        assert created.status_code == 201
    with capture_sql(app.state.engine) as statements:
        response = client.get("/api/projects")

    assert response.status_code == 200
    rows = response.json()
    assert [row["name"] for row in rows] == [f"Проект {index:02}" for index in reversed(range(12))]
    assert rows[0]["origins"] == ["https://example.test", "https://preview11.example.test"]
    assert {row["role"] for row in rows} == {"owner"}
    assert len(statements) <= 4


def test_message_batches_locks_and_reuses_inserted_operation(api, project):
    """Два вложения блокируются одним запросом, новая операция не перечитывается."""
    import io

    from PIL import Image

    client, app = api
    path = f"/api/v1/projects/{project['id']}"
    data = io.BytesIO()
    Image.new("RGB", (20, 20)).save(data, "PNG")
    files = [
        client.post(
            path + "/attachments", files={"file": ("shot.png", data.getvalue(), "image/png")}
        ).json()["id"]
        for _ in range(2)
    ]
    payload = new_comment() | {"attachmentIds": files, "captureState": "captured"}
    with capture_sql(app.state.engine) as statements:
        result = client.post(path + "/threads", json=payload)
    assert result.is_success
    assert {a["id"] for a in result.json()["comments"][0]["attachments"]} == set(files)
    locks = [sql for sql in statements if "FROM attachments" in sql and "FOR UPDATE" in sql]
    reads = [sql for sql in statements if "FROM operations" in sql]
    assert len(statements) <= 13
    assert (len(locks), len(reads)) == (1, 0), len(statements)
    repeated = client.post(path + "/threads", json=payload)
    assert repeated.json() == result.json()


def test_warm_session_checks_user_and_credential_in_one_query(api):
    """Каждый запрос заново проверяет статус пользователя и сессии без второго обращения к БД."""
    client, app = api
    assert client.get("/api/auth/me").is_success
    with capture_sql(app.state.engine) as statements:
        assert client.get("/api/auth/me").is_success
    assert len(statements) == 1


def test_personal_queue_loads_only_summary_columns(api, project):
    """Карточки очереди не требуют всех полей обсуждения или отдельного запроса на строку."""
    client, app = api
    created = []
    for index in range(51):
        body = new_comment()
        body["anchor"]["key"] = f"work-{index}"
        body["body"] = "Длинное сообщение " * 20
        saved = client.post(f"/api/v1/projects/{project['id']}/threads", json=body)
        assert saved.is_success
        created.append(saved.json()["id"])
    with capture_sql(app.state.engine) as statements:
        response = client.get("/api/notifications/work", params={"projectId": project["id"]})
    assert response.status_code == 200
    rows = response.json()["items"]
    assert response.json()["nextOffset"] == 50
    assert len(rows) == 50 and all(len(row["preview"]) == 180 for row in rows)
    assert len(statements) <= 2
    assert not any(
        "threads.anchor_digest" in sql or "threads.page_key" in sql for sql in statements
    )

    tail = client.get(
        "/api/notifications/work",
        params={"projectId": project["id"], "offset": response.json()["nextOffset"]},
    ).json()
    assert tail["nextOffset"] is None
    assert [row["threadId"] for row in rows + tail["items"]] == created[::-1]
