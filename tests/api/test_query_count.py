"""Список обсуждений не делает отдельный запрос на автора и снимки каждого сообщения."""

from sqlalchemy import event

from .conftest import new_comment


def test_thread_list_batches_comments_authors_and_images(api, project):
    client, app = api
    path = f"/api/v1/projects/{project['id']}/threads"
    for index in range(10):
        body = new_comment()
        body["anchor"]["key"] = "block-" + str(index)
        client.post(path, json=body)
    statements = []

    def record(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(app.state.engine, "before_cursor_execute", record)
    try:
        result = client.get(path)
        assert len(result.json()["threads"]) == 10
        assert len(statements) <= 8
    finally:
        event.remove(app.state.engine, "before_cursor_execute", record)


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
    statements = []

    def record(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(app.state.engine, "before_cursor_execute", record)
    try:
        response = client.get("/api/projects")
    finally:
        event.remove(app.state.engine, "before_cursor_execute", record)

    assert response.status_code == 200
    rows = response.json()
    assert [row["name"] for row in rows] == [f"Проект {index:02}" for index in range(12)]
    assert rows[-1]["origins"] == ["https://example.test", "https://preview11.example.test"]
    assert {row["role"] for row in rows} == {"owner"}
    assert len(statements) <= 4
