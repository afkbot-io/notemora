"""Доступ по группе проверяется так же, как прямое назначение."""

from uuid import uuid4

from .conftest import new_comment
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


def test_notification_is_private_and_disappears_when_group_access_is_removed(api, project):
    admin, app = api
    member, user_id = new_user(admin, app, "notification-member@example.test")
    path = f"/api/projects/{project['id']}"
    group_id = admin.post(path + "/groups", json={"name": "Проверка уведомлений"}).json()["id"]
    members = f"{path}/groups/{group_id}/members"
    assert (
        admin.put(
            members, json={"email": "notification-member@example.test", "role": "member"}
        ).status_code
        == 200
    )
    assert admin.put(f"{path}/groups/{group_id}", json={"role": "member"}).status_code == 200
    prefix = f"/api/v1/projects/{project['id']}/threads"
    item = member.post(prefix, json=new_comment()).json()
    thread = f"{prefix}/{item['id']}"
    assert admin.patch(thread + "/assignee", json={"assigneeId": user_id}).status_code == 200
    reply = {
        "requestId": str(uuid4()),
        "parentCommentId": item["comments"][0]["id"],
        "body": "Ответ",
    }
    assert admin.post(thread + "/comments", json=reply).status_code == 201
    assert admin.post(thread + "/comments", json=reply).status_code == 201
    assert admin.get("/api/notifications").json() == []
    rows = member.get("/api/notifications").json()
    assert member.get("/api/notifications", params={"projectId": project["id"]}).json() == rows
    other = admin.post("/api/projects", json={"name": "Фильтр уведомлений"}).json()
    assert member.get("/api/notifications", params={"projectId": other["id"]}).json() == []
    assert [row["kind"] for row in rows] == ["comment", "assigned"]
    assert all(row["threadId"] == item["id"] and row["readAt"] is None for row in rows)
    work = member.get("/api/notifications/work").json()["items"]
    assert [row["threadId"] for row in work] == [item["id"]]
    assert work[0]["assigned"] and work[0]["participated"] and work[0]["unread"] == 2
    action = f"/api/notifications/{rows[0]['id']}/read"
    assert admin.post(action).status_code == 404
    assert member.post(action).status_code == 204
    assert member.get("/api/notifications").json()[0]["readAt"]
    mention = {"requestId": str(uuid4()), "body": "Посмотрите", "mentionId": user_id}
    assert admin.post(thread + "/comments", json=mention).status_code == 201
    assert admin.post(thread + "/comments", json=mention).status_code == 201
    assert (
        member.get("/api/notifications/work?category=mentioned").json()["items"][0]["unread"] == 2
    )
    assert member.post(f"/api/notifications/work/{item['id']}/read").status_code == 204
    assert not member.get("/api/notifications/work?category=unread").json()["items"]
    assert admin.delete(f"{members}/{user_id}").status_code == 204
    assert member.get("/api/notifications").json() == []
    assert member.post(action).status_code == 404
    assert member.get("/api/notifications/work").json()["items"] == []
