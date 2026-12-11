"""Папки относятся к проекту, а каталог не меняет опубликованные ссылки."""

from .test_sites import archive, new_user, publish


def test_nested_folders_keep_sites_when_moving_and_removing(api, project):
    client, _ = api
    base = f"/api/v1/projects/{project['id']}"
    folders = base + "/site-folders"
    parent = client.post(folders, json={"name": "Прототипы"})
    assert parent.status_code == 201, parent.text
    parent_id = parent.json()["id"]
    child = client.post(folders, json={"name": "Корзина", "parentId": parent_id}).json()
    assert client.post(folders, json={"name": "прототипы"}).status_code == 409
    assert client.patch(f"{folders}/{parent_id}", json={"parentId": child["id"]}).status_code == 422
    site = publish(client, project, folderId=child["id"]).json()
    assert site["folderId"] == child["id"]
    assert site["owner"]["name"] == "Владелец"

    changed = client.patch(f"{folders}/{child['id']}", json={"name": "Каталог"})
    assert changed.status_code == 200 and changed.json()["name"] == "Каталог"
    conflict = client.post(folders, json={"name": "Каталог"}).json()
    assert client.delete(f"{folders}/{parent_id}").status_code == 409
    assert client.get(base + "/sites").json()[0]["folderId"] == child["id"]
    assert client.delete(f"{folders}/{conflict['id']}").status_code == 204
    assert client.delete(f"{folders}/{parent_id}").status_code == 204
    assert client.get(folders).json() == [{**changed.json(), "parentId": None}]
    assert client.delete(f"{folders}/{child['id']}").status_code == 204
    stored = client.get(base + "/sites").json()[0]
    assert stored["folderId"] is None
    assert stored["url"] == site["url"]
    assert stored["version"] == site["version"]
    assert stored["expiresAt"] == site["expiresAt"]


def test_owner_assignment_publication_and_project_permissions(api, project):
    client, app = api
    guest, guest_id = new_user(client, app, "guest@example.test")
    team, team_id = new_user(client, app, "teammate@example.test")
    outsider, outsider_id = new_user(client, app, "outsider@example.test")
    for email, role in (("guest@example.test", "guest"), ("teammate@example.test", "member")):
        r = client.post(
            f"/api/projects/{project['id']}/members", json={"email": email, "role": role}
        )
        assert r.status_code == 201, r.text
    base = f"/api/v1/projects/{project['id']}"
    folders = base + "/site-folders"
    another = client.post("/api/projects", json={"name": "Другой проект"}).json()
    other_folder = client.post(
        f"/api/v1/projects/{another['id']}/site-folders", json={"name": "Папка"}
    )
    assert other_folder.status_code == 201
    foreign_id = other_folder.json()["id"]
    folder = team.post(folders, json={"name": "Команда"}).json()
    assert team.post(folders, json={"name": "Чужая", "parentId": foreign_id}).status_code == 404
    assert guest.get(folders).json() == [folder]
    assert guest.post(folders, json={"name": "Новая"}).status_code == 403
    assert outsider.get(folders).status_code == 404
    created = team.post(
        base + "/sites/files",
        json={
            "name": "Пример",
            "folderId": folder["id"],
            "files": [{"path": "index.html", "content": "<h1>Site</h1>"}],
        },
    )
    assert created.status_code == 201, created.text
    site = created.json()
    assert site["owner"]["id"] == team_id
    url = f"{base}/sites/{site['id']}"
    assert guest.patch(url, json={"folderId": None}).status_code == 403
    assert team.patch(url, json={"folderId": foreign_id}).status_code == 404
    assert team.patch(url, json={"ownerId": outsider_id}).status_code == 422
    reassigned = team.patch(url, json={"ownerId": guest_id})
    assert reassigned.status_code == 200 and reassigned.json()["owner"]["id"] == guest_id
    replaced = publish(team, project, archive(**{"index.html": "<h1>Версия 2</h1>"}), site["id"])
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["owner"]["id"] == guest_id
    assert replaced.json()["folderId"] == folder["id"]
    assert guest.get(base + "/sites").json() == [replaced.json()]
    moved = team.patch(url, json={"folderId": None}).json()
    assert moved["folderId"] is None and moved["owner"]["id"] == guest_id
