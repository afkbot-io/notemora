"""Доступ по группе проверяется так же, как прямое назначение."""

from .test_sites import new_user, publish


def test_reusable_group_roles_and_immediate_revocation(api, project):
    admin, app = api
    user, user_id = new_user(admin, app, "group-member@example.test")
    other = admin.post("/api/projects", json={"name": "Другой проект", "origins": []}).json()
    path = f"/api/projects/{project['id']}"
    other_path = f"/api/projects/{other['id']}"
    assert user.get("/api/projects").json() == []
    group = admin.post(path + "/groups", json={"name": "Дизайн"})
    assert group.status_code == 201, group.text
    group_id = group.json()["id"]
    members = f"/groups/{group_id}/members"
    assert (
        admin.put(
            path + members, json={"email": "group-member@example.test", "role": "member"}
        ).status_code
        == 200
    )
    assert admin.put(path + f"/groups/{group_id}", json={"role": "guest"}).status_code == 200
    assert admin.put(other_path + f"/groups/{group_id}", json={"role": "member"}).status_code == 200
    assert {item["id"]: item["role"] for item in user.get("/api/projects").json()} == {
        project["id"]: "guest",
        other["id"]: "member",
    }
    assert publish(user, project).status_code == 403
    assert publish(user, other).status_code == 201
    rows = admin.get(other_path + "/members").json()
    inherited = next(row for row in rows if row["id"] == user_id)
    assert inherited["direct"] is False
    assert inherited["effectiveRole"] == "member"
    assert user.get(other_path + "/groups").status_code == 403
    assert user.put(other_path + f"/groups/{group_id}", json={"role": "member"}).status_code == 403
    assert admin.put(path + f"/groups/{group_id}", json={"role": "owner"}).status_code == 422
    assert (
        admin.post(
            path + "/members", json={"email": "group-member@example.test", "role": "member"}
        ).status_code
        == 201
    )
    assert admin.delete(other_path + members + f"/{user_id}").status_code == 204
    assert {item["id"]: item["role"] for item in user.get("/api/projects").json()} == {
        project["id"]: "member"
    }
    assert publish(user, other).status_code == 404
    assert publish(user, project).status_code == 201
