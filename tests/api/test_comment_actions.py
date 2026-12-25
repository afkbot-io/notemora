"""Отметки и прямые ответы сохраняются с соблюдением прав и срока сообщения."""

from datetime import timedelta
from uuid import uuid4

from fastapi.testclient import TestClient
from review_platform.models import Comment
from review_platform.reviews import purge_expired
from review_platform.time import utcnow
from sqlalchemy.orm import Session

from .conftest import new_comment


def test_reply_has_one_level_and_keeps_its_own_lifetime(api, project):
    client, app = api
    path = f"/api/v1/projects/{project['id']}"
    thread = client.post(path + "/threads", json=new_comment()).json()
    parent = thread["comments"][0]
    reply_url = path + f"/threads/{thread['id']}/comments"
    payload = {"body": "Прямой ответ", "requestId": str(uuid4()), "parentCommentId": parent["id"]}
    result = client.post(reply_url, json=payload)
    assert result.status_code == 201, result.text
    reply = result.json()["comments"][1]
    assert reply["parentCommentId"] == parent["id"]
    assert client.post(reply_url, json=payload).json()["comments"][1]["id"] == reply["id"]
    assert client.post(reply_url, json={**payload, "parentCommentId": None}).status_code == 409
    nested = {**payload, "requestId": str(uuid4()), "parentCommentId": reply["id"]}
    assert client.post(reply_url, json=nested).status_code == 422

    another = new_comment()
    another["anchor"]["key"] = "id:another"
    other = client.post(path + "/threads", json=another).json()
    assert (
        client.post(
            path + f"/threads/{other['id']}/comments", json={**payload, "requestId": str(uuid4())}
        ).status_code
        == 404
    )
    with Session(app.state.engine) as db:
        db.get(Comment, parent["id"]).expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
        assert purge_expired(db, app.state.storage)["comments"] == 1
    remaining = client.get(path + f"/threads/{thread['id']}").json()["comments"]
    assert [item["id"] for item in remaining] == [reply["id"]]
    assert remaining[0]["parentCommentId"] == parent["id"]
    assert client.post(reply_url, json={**payload, "requestId": str(uuid4())}).status_code == 404


def test_comment_status_is_shared_and_requires_write_access(api, project):
    client, app = api
    path = f"/api/v1/projects/{project['id']}"
    thread = client.post(path + "/threads", json=new_comment()).json()
    comment = thread["comments"][0]
    url = path + f"/comments/{comment['id']}/status"
    fixed = {"mark": "fixed", "checked": True}
    confirmed = {"mark": "confirmed", "checked": True}
    assert comment["status"] == "open"
    assert client.put(url, json=confirmed).status_code == 409
    assert client.put(url, json=fixed).json()["comments"][0]["status"] == "fixed"
    assert client.put(url, json=confirmed).json()["comments"][0]["status"] == "confirmed"
    assert client.put(url, json=fixed).json()["comments"][0]["status"] == "confirmed"

    token = client.post(
        "/api/tokens",
        json={"name": "Чтение", "projectIds": [project["id"]], "scopes": ["comments:read"]},
    ).json()["secret"]
    with TestClient(app, headers={"Authorization": "Bearer " + token}) as reader:
        shared = reader.get(path + f"/threads/{thread['id']}").json()["comments"][0]
        assert shared["status"] == "confirmed"
        assert shared["expiresAt"] == comment["expiresAt"]
        assert reader.put(url, json={**confirmed, "checked": False}).status_code == 403

    unchecked = client.put(url, json={**confirmed, "checked": False})
    assert unchecked.json()["comments"][0]["status"] == "fixed"
    assert client.put(url, json=confirmed).status_code == 200
    unchecked = client.put(url, json={**fixed, "checked": False})
    assert unchecked.json()["comments"][0]["status"] == "open"
    other = client.post("/api/projects", json={"name": "Другой", "origins": []}).json()
    assert client.put(url.replace(project["id"], other["id"]), json=fixed).status_code == 404
    assert client.delete(path + f"/comments/{comment['id']}").status_code == 204
    assert client.put(url, json=fixed).status_code == 404


def test_filter_by_live_comment_status_preserves_thread(api, project):
    client, app = api
    base = f"/api/v1/projects/{project['id']}"
    url = base + "/threads"
    thread = client.post(url, json=new_comment()).json()
    comment = thread["comments"][0]
    assert client.get(url + "?status=confirmed").json()["threads"] == []
    assert client.get(url + "?status=unsupported").status_code == 422
    client.put(base + f"/comments/{comment['id']}/status", json={"mark": "fixed", "checked": True})
    assert client.get(url + "?status=open").json()["threads"] == []
    reply = {"body": "Второй вопрос", "requestId": str(uuid4())}
    assert client.post(url + f"/{thread['id']}/comments", json=reply).status_code == 201
    for status in ("fixed", "open"):
        rows = client.get(url, params={"status": status}).json()["threads"]
        assert [c["status"] for c in rows[0]["comments"]] == ["fixed", "open"]
    with Session(app.state.engine) as db:
        db.get(Comment, comment["id"]).expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
    assert client.get(url + "?status=fixed").json()["threads"] == []
