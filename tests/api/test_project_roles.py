"""Полномочия гостя, команды и администратора внутри проекта."""

import pytest

from .conftest import new_comment
from .test_sites import new_user, publish


@pytest.mark.parametrize("role", ["member", "moderator"])
def test_team_can_manage_sites_settings_and_discussions_without_managing_access(api, project, role):
    admin, app = api
    team, user_id = new_user(admin, app, "team@example.test")
    project_path = f"/api/projects/{project['id']}"
    membership = f"{project_path}/members/{user_id}"
    assert (
        admin.post(
            f"{project_path}/members", json={"email": "team@example.test", "role": role}
        ).status_code
        == 201
    )
    url = f"/api/v1/projects/{project['id']}"
    assert (
        team.put(
            project_path, json={"name": "Новая версия проекта", "origins": project["origins"]}
        ).json()["role"]
        == role
    )

    site_response = publish(team, project)
    assert site_response.status_code == 201, site_response.text
    site = site_response.json()
    assert publish(team, project, site_id=site["id"]).status_code == 200
    assert team.delete(f"{url}/sites/{site['id']}").status_code == 204

    discussion = admin.post(f"{url}/threads", json=new_comment()).json()
    comment = discussion["comments"][0]
    thread = team.get(f"{url}/threads/{discussion['id']}").json()
    assert thread["comments"][0]["canDelete"] and thread["comments"][0]["canSetStatus"]
    comment_url = f"{url}/comments/{comment['id']}"
    assert (
        team.put(f"{comment_url}/status", json={"mark": "fixed", "checked": True}).status_code
        == 200
    )
    assert team.delete(comment_url).status_code == 204

    assert team.get(f"{project_path}/members").status_code == 200
    assert team.patch(membership, json={"role": "owner"}).status_code == 403
    assert (
        team.post(
            f"{project_path}/members", json={"email": "team@example.test", "role": "owner"}
        ).status_code
        == 403
    )
    assert team.delete(membership).status_code == 403
    assert (
        team.post("/api/projects", json={"name": "Ещё один проект", "origins": []}).status_code
        == 403
    )


def test_guest_can_comment_and_admin_can_change_the_guest_role(api, project):
    admin, app = api
    guest, user_id = new_user(admin, app, "guest@example.test")
    project_path = f"/api/projects/{project['id']}"
    members = f"{project_path}/members"
    target = f"{members}/{user_id}"
    assert admin.patch(target, json={"role": "guest"}).status_code == 404
    assert (
        admin.post(members, json={"email": "guest@example.test", "role": "guest"}).status_code
        == 201
    )
    prefix = f"/api/v1/projects/{project['id']}"
    assert guest.get(members).status_code == 403
    assert guest.put(project_path, json={"name": "Новое имя", "origins": []}).status_code == 403
    assert publish(guest, project).status_code == 403

    discussion = guest.post(f"{prefix}/threads", json=new_comment())
    assert discussion.status_code == 201
    comment = discussion.json()["comments"][0]
    assert comment["canDelete"] and not comment["canSetStatus"]
    url = f"{prefix}/comments/{comment['id']}"
    assert guest.put(f"{url}/status", json={"mark": "fixed", "checked": True}).status_code == 403
    assert guest.delete(url).status_code == 204

    assert admin.patch(target, json={"role": "member"}).json()["role"] == "member"
    assert publish(guest, project).status_code == 201
    assert admin.patch(target, json={"role": "owner"}).json()["role"] == "owner"
    assert guest.patch(target, json={"role": "guest"}).status_code == 409
