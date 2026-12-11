"""Публикация, доступ по проекту и изоляция браузерного просмотра без поддоменов."""

import io
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
from zipfile import ZIP_BZIP2, ZIP_DEFLATED, ZipFile

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from review_platform.models import PublishedSite, PublishedSiteFile, PublishedSiteVersion
from review_platform.site_documents import VIEW_PARAM, content_path
from review_platform.sites import purge_sites
from review_platform.time import utcnow
from sqlalchemy import select
from sqlalchemy.orm import Session

from .conftest import new_comment

ORIGIN = "https://testserver"
ACCEPT = {"Accept": "text/html"}
PASSWORD = "Synthetic-user-password-42"


@pytest.fixture
def sandbox_api(api):
    client, app = api
    app.state.settings.web_origin = ORIGIN
    client.base_url = ORIGIN
    client.headers["Origin"] = ORIGIN
    return client, app


def archive(**files: str) -> bytes:
    output = io.BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as zipped:
        for path, body in files.items():
            zipped.writestr(path, body)
    return output.getvalue()


def publish(client, project, content=None, site_id=None, **options):
    url = f"/api/v1/projects/{project['id']}/sites"
    return client.request(
        "PUT" if site_id else "POST",
        f"{url}/{site_id}" if site_id else url,
        data={"name": "Прототип корзины", **options},
        files={
            "file": (
                "site.zip",
                content
                if content is not None
                else archive(
                    **{
                        "index.html": '<!doctype html><body>Бета<script type="module" src="/assets/app.js"></script></body>',
                        "assets/app.js": "void 0;",
                    }
                ),
                "application/zip",
            )
        },
    )


def new_user(client, app, email):
    invitation = client.post("/api/users", json={"email": email, "name": email})
    assert invitation.status_code == 201
    browser = TestClient(
        app, base_url=client.base_url, headers={"Origin": str(client.base_url).rstrip("/")}
    )
    activation = browser.post(
        "/api/auth/activate",
        json={"token": invitation.json()["activationToken"], "password": PASSWORD},
    )
    assert activation.status_code == 200
    browser.headers["X-CSRF-Token"] = activation.json()["csrfToken"]
    return browser, activation.json()["user"]["id"]


def open_site(browser, site, target="/"):
    view = browser.post("/api/site-access/sandbox", json={"siteId": site["id"], "target": target})
    assert view.status_code == 200, view.text
    frame = view.json()["url"]
    uri = urlsplit(frame)
    assert uri.netloc == "testserver"
    assert uri.path == urlsplit(target).path
    assets = content_path(parse_qs(uri.query)[VIEW_PARAM][0])
    return frame, assets, view


def widget(browser, assets):
    grant = browser.post(assets + "__notemora/widget", headers={"Origin": "null"})
    assert grant.status_code == 200, grant.text
    return {"Origin": "null", "Authorization": "Bearer " + grant.json()["accessToken"]}


def test_sandbox_comments_store_the_exact_route_without_service_or_secret_parameters(
    sandbox_api, project
):
    browser, _ = sandbox_api
    site = publish(browser, project, spa="true").json()
    _, assets, _ = open_site(browser, site, "/guide?mode=demo#transition")
    headers = widget(browser, assets)
    thread_url = f"/api/v1/projects/{project['id']}/threads"
    payload = new_comment()
    payload["context"].update(
        surface="site",
        pageKey="/guide",
        url=ORIGIN + "/guide?token=hidden-from-url",
        sitePath="/guide?mode=demo&token=secret&__notemora_view=fixture#transition?chapter=2&password=hidden",
    )
    saved = browser.post(thread_url, json=payload, headers=headers)
    assert saved.status_code == 201, saved.text
    context = saved.json()["context"]
    assert context["sitePath"] == "/guide?mode=demo#transition?chapter=2"
    assert context["pageKey"] == context["sitePath"]
    assert context["url"] == ORIGIN + "/guide"
    assert (
        browser.post(thread_url, json=payload, headers=headers).json()["id"] == saved.json()["id"]
    )
    payload["requestId"] = str(uuid4())
    payload["context"]["sitePath"] = "/guide?mode=other#transition?chapter=2"
    assert (
        browser.post(thread_url, json=payload, headers=headers).json()["id"] != saved.json()["id"]
    )
    payload["requestId"] = str(uuid4())
    payload["context"]["sitePath"] = "/%2Fexternal.example.test"
    assert browser.post(thread_url, json=payload, headers=headers).status_code == 422


def test_sandbox_publishes_without_wildcard_and_keeps_cabinet_private(sandbox_api, project):
    browser, app = sandbox_api
    response = publish(browser, project, spa="true")
    assert response.status_code == 201, response.text
    site = response.json()
    assert site["url"] == f"{ORIGIN}/sites/{site['id']}/"
    frame, assets, opened = open_site(browser, site, "/checkout?preview=1#/payment")
    cookie = opened.headers["set-cookie"]
    assert cookie.startswith("__Host-notemora_view_")
    assert all(value in cookie for value in ("HttpOnly", "Secure", "SameSite=none", "Path=/"))
    assert "Domain=" not in cookie
    page = browser.get(frame, headers=ACCEPT)
    assert page.status_code == 200, page.text
    assert f"{assets}__notemora/widget.js" in page.text
    assert f"{assets}assets/app.js" in page.text
    csp = page.headers["content-security-policy"]
    assert "sandbox allow-scripts" in csp
    assert "allow-same-origin" not in csp and "allow-top-navigation" not in csp
    assert "x-frame-options" not in page.headers
    assert page.headers["cache-control"] == "private, no-store"
    asset = browser.get(assets + "assets/app.js", headers={"Origin": "null"})
    assert asset.text == "void 0;"
    assert asset.headers["access-control-allow-origin"] == "null"
    assert asset.headers["access-control-allow-credentials"] == "true"
    assert browser.get(assets + "assets/missing.js").status_code == 404
    assert browser.get(frame.replace("https:", "http:")).status_code == 401
    assert browser.get("/api/auth/me", headers={"Origin": "null"}).status_code == 403
    with TestClient(app, base_url=ORIGIN) as outsider:
        assert outsider.get(frame, headers=ACCEPT).status_code == 401
        assert outsider.get(assets + "assets/app.js").status_code == 401
        assert outsider.get(assets + "__notemora/runtime.js").status_code == 401
    denied = browser.post(assets + "__notemora/widget", headers={"Origin": ORIGIN})
    assert denied.status_code == 403
    rights = widget(browser, assets)
    assert browser.get("/api/projects", headers=rights).status_code == 403
    assert browser.get(f"/api/v1/projects/{project['id']}/threads", headers=rights).is_success
    assert browser.get(f"/api/v1/projects/{project['id']}/sites", headers=rights).status_code == 403
    preflight = browser.options(
        f"/api/v1/projects/{project['id']}/threads", headers={"Origin": "null"}
    )
    assert preflight.headers["access-control-allow-origin"] == "null"
    assert "access-control-allow-credentials" not in preflight.headers
    assert browser.options("/api/projects", headers={"Origin": "null"}).status_code == 403


def test_replace_and_expiration_are_atomic(sandbox_api, project):
    client, app = sandbox_api
    created = publish(client, project).json()
    updated = publish(
        client, project, archive(**{"index.html": "<body>Вторая версия</body>"}), created["id"]
    )
    assert updated.status_code == 200 and updated.json()["version"] == 2
    assert updated.json()["url"] == created["url"]
    invalid = publish(
        client, project, archive(**{"index.html": "x", "../private.txt": "y"}), created["id"]
    )
    assert invalid.status_code == 422
    site_path = f"/api/v1/projects/{project['id']}/sites"
    assert [row["version"] for row in client.get(site_path).json()] == [2]
    frame, assets, _ = open_site(client, created)
    assert "Вторая версия" in client.get(frame).text
    with Session(app.state.engine) as db:
        db.get(PublishedSite, created["id"]).expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
    assert client.get(frame).status_code == 404
    assert client.get(assets + "__notemora/runtime.js").status_code == 404
    assert client.get(site_path).json() == []
    with Session(app.state.engine) as db:
        purge_sites(db)
        assert db.scalar(select(PublishedSiteFile.site_id).limit(1)) is None


def test_versions_keep_html_assets_and_comments_with_the_original_build(sandbox_api, project):
    browser, app = sandbox_api
    old = publish(
        browser,
        project,
        archive(**{"index.html": "<h1>Первая сборка</h1>", "style.css": "body{color:red}"}),
        spa="true",
    ).json()
    frame, assets, _ = open_site(browser, old, "/details")
    first = widget(browser, assets)
    threads = f"/api/v1/projects/{project['id']}/threads"
    payload = new_comment()
    payload["context"].update(surface="site", pageKey="/", url=ORIGIN + "/", sitePath="/")
    original = browser.post(threads, json=payload, headers=first).json()
    response = publish(
        browser,
        project,
        archive(**{"index.html": "<h1>Вторая сборка</h1>", "style.css": "body{color:blue}"}),
        site_id=old["id"],
    )
    assert response.status_code == 200
    latest, latest_assets, opened = open_site(browser, old)
    assert opened.json()["version"] == 2
    assert [row["version"] for row in opened.json()["versions"]] == [2, 1]
    assert "Вторая сборка" in browser.get(latest, headers=ACCEPT).text
    assert "Первая сборка" in browser.get(frame, headers=ACCEPT).text
    assert "color:red" in browser.get(assets + "style.css").text
    assert "color:blue" in browser.get(latest_assets + "style.css").text

    previous = browser.post(
        "/api/site-access/sandbox", json={"siteId": old["id"], "target": "/", "version": 1}
    )
    assert previous.status_code == 200 and previous.json()["version"] == 1
    assert "Первая сборка" in browser.get(previous.json()["url"], headers=ACCEPT).text
    fallback = browser.post(
        "/api/site-access/sandbox",
        json={"siteId": old["id"], "target": "/details", "version": 2},
    )
    assert fallback.status_code == 200
    assert urlsplit(fallback.json()["url"]).path == "/"
    assert (
        browser.post(
            "/api/site-access/sandbox", json={"siteId": old["id"], "version": 3}
        ).status_code
        == 404
    )

    second = widget(browser, latest_assets)
    assert browser.get(threads, headers=second).json()["threads"] == []
    assert browser.get(f"{threads}/{original['id']}", headers=second).status_code == 404
    assert browser.get(f"{threads}/{original['id']}", headers=first).status_code == 200
    payload["requestId"] = str(uuid4())
    current = browser.post(threads, json=payload, headers=second).json()
    assert current["id"] != original["id"]
    assert current["siteVersion"] == 2
    assert [row["siteVersion"] for row in current["comments"]] == [2]
    reply = browser.post(
        f"{threads}/{original['id']}/comments",
        json={"requestId": str(uuid4()), "body": "Ответ из кабинета"},
    )
    assert reply.status_code == 201
    assert [row["siteVersion"] for row in reply.json()["comments"]] == [1, 1]
    assert (
        browser.post(
            f"{threads}/{original['id']}/comments",
            json={"requestId": str(uuid4()), "body": "Ответ из другой версии"},
            headers=second,
        ).status_code
        == 404
    )

    with Session(app.state.engine) as db:
        db.get(PublishedSiteVersion, (old["id"], 1)).published_at = utcnow() - timedelta(days=31)
        db.commit()
        purge_sites(db)
        assert db.get(PublishedSiteFile, (old["id"], 1, "index.html")) is None
        assert db.get(PublishedSiteFile, (old["id"], 2, "index.html")) is not None
    _, _, reopened = open_site(browser, old)
    assert [row["version"] for row in reopened.json()["versions"]] == [2]
    assert browser.get(f"{threads}/{original['id']}").status_code == 200


def test_views_and_widget_history_are_scoped_to_the_same_site(sandbox_api, project):
    cabinet, app = sandbox_api
    project_id = project["id"]
    base = f"/api/v1/projects/{project_id}"
    first = publish(cabinet, project, spa="true").json()
    second = publish(cabinet, project).json()
    reader, reader_id = new_user(cabinet, app, "reader@example.test")
    try:
        frame_1, assets_1, _ = open_site(cabinet, first, "/checkout")
        # Знание адреса фрейма не даёт прав через другой аккаунт или другую сессию.
        assert reader.get(frame_1).status_code == 401
        assert (
            reader.post("/api/site-access/sandbox", json={"siteId": first["id"]}).status_code == 404
        )
        assert reader.get(base + "/sites").status_code == 404
        assert (
            cabinet.post(
                f"/api/projects/{project_id}/members",
                json={"email": "reader@example.test", "role": "guest"},
            ).status_code
            == 201
        )
        assert publish(reader, project).status_code == 403
        frame, assets, _ = open_site(reader, first, "/checkout")
        _, other_assets, _ = open_site(reader, second)
        assert reader.get(assets_1 + "assets/app.js").status_code == 401
        one, two = widget(reader, assets), widget(reader, other_assets)
        payload = new_comment()
        payload["context"].update(
            surface="site", pageKey="/checkout", pageTitle="Корзина", url=ORIGIN + "/checkout"
        )
        image = io.BytesIO()
        Image.new("RGB", (20, 20)).save(image, "PNG")
        snapshot = reader.post(
            base + "/attachments",
            files={"file": ("shot.png", image.getvalue(), "image/png")},
            headers=one,
        )
        assert snapshot.status_code == 201, snapshot.text
        image_id = snapshot.json()["id"]
        saved = reader.post(
            base + "/threads",
            json={**payload, "attachmentIds": [image_id], "captureState": "captured"},
            headers=one,
        )
        assert saved.status_code == 201, saved.text
        thread = saved.json()
        assert thread["context"]["siteId"] == first["id"]
        assert thread["context"]["build"] == "v1"
        assert reader.get(base + "/threads/" + thread["id"], headers=two).status_code == 404
        assert reader.get(base + "/attachments/" + image_id, headers=two).status_code == 404
        assert reader.get(base + "/attachments/" + image_id, headers=one).status_code == 200
        assert publish(cabinet, project, site_id=first["id"], spa="true").status_code == 200
        assert reader.get(base + "/threads", headers=one).json()["threads"][0]["id"] == thread["id"]
        for keyword in ["корзина", "увеличить", "reader@example.test", "/checkout"]:
            history = cabinet.get(
                base + "/threads",
                params={"surface": "site", "siteId": first["id"], "search": keyword},
            )
            assert [row["id"] for row in history.json()["threads"]] == [thread["id"]]
        assert cabinet.delete(f"/api/projects/{project_id}/members/{reader_id}").status_code == 204
        assert reader.get(frame).status_code == 404
        assert reader.get(assets + "assets/app.js").status_code == 404
        assert reader.get(base + "/threads", headers=one).status_code == 404
        assert cabinet.delete(base + "/sites/" + first["id"]).status_code == 204
        assert cabinet.get(base + "/threads/" + thread["id"]).status_code == 200
        assert any(
            row["id"] == first["id"] and row["url"] is None
            for row in cabinet.get(base + "/sites?include_expired=true").json()
        )
    finally:
        reader.close()


@pytest.mark.parametrize(
    ("content", "status", "detail"),
    [
        (b"7z\xbc\xaf\x27\x1c", 415, "только ZIP"),
        (b"PK\x03\x04", 422, "повреждён"),
        (archive(**{"dist/index.html": "<body>Страница</body>"}), 422, "в корне ZIP"),
        (archive(**{"index.html": "<meta http-equiv='Content-Security-Policy'>"}), 422, "meta CSP"),
        (archive(**{"index.html": "<body>Страница</body>", ".env": "SYNTHETIC=true"}), 422, ".env"),
    ],
)
def test_unsupported_archives_have_actionable_errors(sandbox_api, project, content, status, detail):
    browser, _ = sandbox_api
    response = publish(browser, project, content)
    assert response.status_code == status, response.text
    assert detail.casefold() in response.json()["detail"].casefold()


def test_package_validation_and_static_html_routes(sandbox_api, project):
    browser, _ = sandbox_api
    unsupported = io.BytesIO()
    with ZipFile(unsupported, "w", ZIP_BZIP2) as compressed:
        compressed.writestr("index.html", "test")
    assert "Store и Deflate" in publish(browser, project, unsupported.getvalue()).json()["detail"]
    content = archive(
        **{
            "index.html": "<!doctype html><body><textarea>проверка </body></textarea></body>",
            "about.html": "<head><title>Страница</title></head><body>О проекте</body>",
            "__MACOSX/._about.html": "метаданные",
            "guide/index.html": '<body><img src="../logo.svg">Руководство</body>',
            "logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
        }
    )
    saved = publish(browser, project, content)
    assert saved.status_code == 201, saved.text
    site = saved.json()
    frame, assets, _ = open_site(browser, site, "/about")
    page = browser.get(frame, headers=ACCEPT)
    assert "О проекте" in page.text
    assert page.text.startswith("<head><base ")
    assert browser.get(assets + "__MACOSX/._about.html").status_code == 404
    guide, _, _ = open_site(browser, site, "/guide?p=1")
    result = browser.get(guide, headers=ACCEPT)
    assert result.url.path == "/guide/"
    assert "Руководство" in result.text


def test_sandbox_embeds_private_fonts_in_authorized_styles(sandbox_api, project):
    browser, app = sandbox_api
    content = archive(
        **{
            "index.html": (
                '<link rel="stylesheet" href="/assets/css/app.css">'
                "<style>@font-face { font-family: Inline; src: url(/fonts/icons.ttf) }</style>"
            ),
            "assets/css/app.css": (
                '@font-face{font-family: Main;src:url("../../fonts/main%20font.woff2")}'
                "@font-face{font-family: Icons;src:url(/fonts/icons.ttf)}"
                ".example::after { content: 'url(/fonts/icons.ttf)' }"
                ".cover { background: url(../../cover.png) }"
            ),
            "fonts/main font.woff2": "font bytes",
            "fonts/icons.ttf": "icon bytes",
        }
    )
    saved = publish(browser, project, content)
    assert saved.status_code == 201
    frame, assets, _ = open_site(browser, saved.json())
    page = browser.get(frame, headers=ACCEPT)
    style = browser.get(assets + "assets/css/app.css", headers={"Origin": "null"})
    assert style.status_code == 200
    assert "data:font/woff2;base64,Zm9udCBieXRlcw==" in style.text
    assert "data:font/ttf;base64,aWNvbiBieXRlcw==" in style.text
    assert "data:font/ttf;base64,aWNvbiBieXRlcw==" in page.text
    assert "content: 'url(/fonts/icons.ttf)'" in style.text
    assert "url(../../cover.png)" in style.text
    with TestClient(app, base_url=ORIGIN) as outsider:
        assert outsider.get(assets + "assets/css/app.css").status_code == 401
        assert outsider.get(assets + "fonts/icons.ttf").status_code == 401


def test_invited_guest_lists_and_opens_site_with_widget(sandbox_api, project):
    admin, app = sandbox_api
    site = publish(admin, project).json()
    other_project = admin.post(
        "/api/projects", json={"name": "Закрытый проект", "origins": []}
    ).json()
    other_site = publish(admin, other_project).json()
    invitation = admin.post(
        "/api/users",
        json={
            "email": "reviewer@example.test",
            "name": "Участник",
            "projectId": project["id"],
            "projectRole": "guest",
        },
    )
    assert invitation.status_code == 201
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as member:
        activation = member.post(
            "/api/auth/activate",
            json={"token": invitation.json()["activationToken"], "password": PASSWORD},
        )
        assert activation.status_code == 200
        assert activation.json()["user"]["owner"] is False
        member.headers["X-CSRF-Token"] = activation.json()["csrfToken"]
        assert member.get("/api/projects").json() == [{**project, "role": "guest"}]
        path = f"/api/v1/projects/{project['id']}/sites"
        rows = member.get(path)
        assert rows.status_code == 200
        assert [(row["id"], row["url"]) for row in rows.json()] == [(site["id"], site["url"])]
        frame, assets, _ = open_site(member, site)
        assert member.get(frame, headers=ACCEPT).status_code == 200
        assert member.get(assets + "assets/app.js", headers={"Origin": "null"}).status_code == 200
        rights = widget(member, assets)
        assert member.get(f"/api/v1/projects/{project['id']}/threads", headers=rights).is_success
        assert publish(member, project).status_code == 403
        assert member.get(f"/api/v1/projects/{other_project['id']}/sites").status_code == 404
        assert (
            member.post(
                "/api/site-access/sandbox", json={"siteId": other_site["id"], "target": "/"}
            ).status_code
            == 404
        )


def test_invite_to_missing_project_creates_no_account(api):
    admin, _ = api
    invite = {"email": "reviewer@example.test", "name": "Участник"}
    rejected = admin.post(
        "/api/users", json={**invite, "projectId": "00000000-0000-0000-0000-000000000000"}
    )
    assert rejected.status_code == 404
    assert admin.post("/api/users", json=invite).status_code == 201


def test_site_review_closes_and_the_next_comment_starts_another(sandbox_api, project):
    browser, _ = sandbox_api
    base = f"/api/v1/projects/{project['id']}"
    site = publish(browser, project).json()
    _, assets, _ = open_site(browser, site)
    access = widget(browser, assets)
    initial = new_comment()
    initial["context"].update(surface="site", pageKey="/", url=ORIGIN + "/")
    saved = browser.post(base + "/threads", json=initial, headers=access)
    assert saved.status_code == 201
    thread = saved.json()
    review_id = thread["reviewId"]
    reviews = base + "/reviews"
    renamed = browser.patch(reviews + "/" + review_id, json={"name": "Корзина"})
    assert renamed.status_code == 200 and renamed.json()["name"] == "Корзина"
    assert publish(browser, project, site_id=site["id"]).status_code == 200
    current = browser.get(reviews, params={"siteId": site["id"]}).json()["items"][0]
    assert (current["startedVersion"], current["siteVersion"]) == (1, 2)
    assert browser.post(reviews + "/" + review_id + "/close").status_code == 200
    assert browser.get(base + "/threads", headers=access).json()["threads"] == []
    archived = browser.get(base + "/threads", params={"reviewId": review_id}).json()["threads"]
    assert [row["id"] for row in archived] == [thread["id"]]
    reply = {"requestId": str(uuid4()), "body": "Ответ после закрытия"}
    assert (
        browser.post(
            base + f"/threads/{thread['id']}/comments", json=reply, headers=access
        ).status_code
        == 409
    )
    assert (
        browser.post(base + "/threads", json=initial, headers=access).json()["id"] == thread["id"]
    )
    second = browser.post(
        base + "/threads", json={**initial, "requestId": str(uuid4())}, headers=access
    )
    assert second.status_code == 201
    assert second.json()["reviewId"] != review_id
    assert second.json()["id"] != thread["id"]
