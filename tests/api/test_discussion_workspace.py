"""Проверка управления проектом и ответственных в живой базе."""

import io

from PIL import Image
from review_platform.reviews import purge_expired
from sqlalchemy.orm import Session

from .conftest import new_comment
from .test_sites import new_user, publish


def test_project_admin_can_delete_project_and_queue_its_screenshots(api, project):
    admin, app = api
    member, user_id = new_user(admin, app, "workspace@example.test")
    path = f"/api/projects/{project['id']}"
    prefix = f"/api/v1/projects/{project['id']}"
    assert (
        admin.post(path + "/members", json={"email": "workspace@example.test"}).status_code == 201
    )
    assert publish(admin, project).status_code == 201
    data = io.BytesIO()
    Image.new("RGB", (4, 4)).save(data, "PNG")
    image = admin.post(
        prefix + "/attachments", files={"file": ("shot.png", data.getvalue(), "image/png")}
    ).json()
    assert (
        admin.post(
            prefix + "/threads", json=new_comment() | {"attachmentIds": [image["id"]]}
        ).status_code
        == 201
    )
    assert member.delete(path).status_code == 403
    assert admin.patch(path + f"/members/{user_id}", json={"role": "owner"}).status_code == 200
    assert member.delete(path).status_code == 204
    assert admin.get(prefix + "/sites").status_code == 404
    assert admin.get(prefix + f"/attachments/{image['id']}").status_code == 404
    assert all(row["id"] != project["id"] for row in admin.get("/api/projects").json())
    with Session(app.state.engine) as db:
        assert purge_expired(db, app.state.storage)["attachments"] == 1


def test_assignee_requires_project_team_filters_and_is_cleared_on_demotion(api, project):
    admin, app = api
    team, team_id = new_user(admin, app, "assignee@example.test")
    guest, guest_id = new_user(admin, app, "reviewer@example.test")
    _, outsider_id = new_user(admin, app, "external@example.test")
    project_members = f"/api/projects/{project['id']}/members"
    assert admin.post(project_members, json={"email": "assignee@example.test"}).status_code == 201
    assert (
        admin.post(
            project_members, json={"email": "reviewer@example.test", "role": "guest"}
        ).status_code
        == 201
    )
    prefix = f"/api/v1/projects/{project['id']}/threads"
    first = guest.post(prefix, json=new_comment()).json()["id"]
    second_body = new_comment()
    second_body["anchor"]["key"] = "another-element"
    second = guest.post(prefix, json=second_body).json()["id"]
    endpoint = prefix + f"/{first}/assignee"
    assert guest.patch(endpoint, json={"assigneeId": team_id}).status_code == 403
    assert team.patch(endpoint, json={"assigneeId": outsider_id}).status_code == 422
    assert team.patch(endpoint, json={"assigneeId": guest_id}).status_code == 422
    result = team.patch(endpoint, json={"assigneeId": team_id})
    assert result.status_code == 200
    assert result.json()["assignee"]["id"] == team_id
    assert guest.get(prefix + f"/{first}").json()["assignee"]["id"] == team_id
    assert [
        row["id"] for row in team.get(prefix, params={"assignee": team_id}).json()["threads"]
    ] == [first]
    assert [
        row["id"] for row in team.get(prefix, params={"assignee": "unassigned"}).json()["threads"]
    ] == [second]
    assert admin.patch(project_members + f"/{team_id}", json={"role": "guest"}).status_code == 200
    assert guest.get(prefix + f"/{first}").json()["assignee"] is None
