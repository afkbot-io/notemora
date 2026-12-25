"""Проверки загрузки списка проектов."""

from sqlalchemy import event


def test_project_list_query_count(api):
    client, app = api
    queries = []

    def record(*args):
        queries.append(args[2])

    event.listen(app.state.engine, "before_cursor_execute", record)
    try:
        for i in range(8):
            response = client.post(
                "/api/projects", json={"name": f"Team {i}", "origins": [f"https://p{i}.test"]}
            )
            assert response.status_code == 201
            if i == 0:
                queries.clear()
                assert client.get("/api/projects").status_code == 200
                baseline = len(queries)
        queries.clear()
        rows = client.get("/api/projects").json()
        assert [row["origins"] for row in rows] == [
            [f"https://p{i}.test"] for i in reversed(range(8))
        ]
        assert len(queries) == baseline
    finally:
        event.remove(app.state.engine, "before_cursor_execute", record)
