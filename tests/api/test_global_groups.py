"""Группы создаются отдельно от проектов и подключаются повторно."""


def test_group_can_be_created_before_any_project(api):
    client, _ = api
    created = client.post("/api/groups", json={"name": "Проверка каталога"})
    assert created.status_code == 201, created.text
    group = created.json()["id"]
    assert client.get("/api/groups").json() == [
        {
            "id": group,
            "name": "Проверка каталога",
            "role": None,
            "editable": True,
            "memberCount": 0,
            "projectCount": 0,
        }
    ]
    first = client.post("/api/projects", json={"name": "Первый"}).json()["id"]
    second = client.post("/api/projects", json={"name": "Второй"}).json()["id"]
    for project in (first, second):
        assert (
            client.put(
                f"/api/projects/{project}/groups/{group}", json={"role": "guest"}
            ).status_code
            == 200
        )
    assert client.get("/api/groups").json()[0]["projectCount"] == 2
    assert client.delete(f"/api/projects/{first}/groups/{group}").status_code == 204
    assert client.get("/api/groups").json()[0]["projectCount"] == 1


def test_group_registry_respects_system_and_project_permissions(api, project):
    from .test_sites import new_user

    client, app = api
    member, _ = new_user(client, app, "owner-project@example.test")
    group = client.post("/api/groups", json={"name": "Группа сервиса"}).json()["id"]
    assert member.get("/api/groups").status_code == 403
    assert member.post("/api/groups", json={"name": "Недоступно"}).status_code == 403
    project_id = project["id"]
    membership = client.post(
        f"/api/projects/{project_id}/members",
        json={"email": "owner-project@example.test", "role": "owner"},
    )
    assert membership.status_code == 201
    created = member.post("/api/groups", json={"name": "Группа проекта"})
    assert created.status_code == 201
    own = created.json()["id"]
    assert [row["id"] for row in member.get("/api/groups").json()] == [own]
    assert member.patch(f"/api/groups/{group}", json={"name": "Чужая"}).status_code == 404
    assert (
        client.put(f"/api/projects/{project_id}/groups/{own}", json={"role": "member"}).status_code
        == 200
    )
    assert member.patch(f"/api/groups/{own}", json={"name": "Команда"}).status_code == 200
