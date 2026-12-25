"""Матрица выдачи служебных скриптов для кабинета, превью и публичной ссылки."""

import json
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
from review_platform.site_documents import VIEW_PARAM, content_path

from .test_sites import publish


def test_runtime_and_widget_scopes(api, project, tmp_path):
    """Роутер доступен всем трём режимам, SDK только авторизованному просмотру."""
    owner, app = api
    origin = "https://testserver"
    app.state.settings.web_origin = origin
    owner.base_url = origin
    owner.headers["Origin"] = origin
    dist = tmp_path / "dist"
    sdk = dist / "sdk"
    sdk.mkdir(parents=True)
    (sdk / "review.js").write_text("export function initReview() {}")
    app.state.settings.web_dist = dist
    site = publish(owner, project).json()
    path = f"/api/v1/projects/{project['id']}/sites/{site['id']}"

    def view(preview: bool) -> str:
        return owner.post(
            "/api/site-access/sandbox", json={"siteId": site["id"], "preview": preview}
        ).json()["url"]

    public = owner.patch(path, json={"public": True}).json()["publicUrl"]
    with TestClient(app, base_url=origin) as anon:
        for actor, url, widget in [
            (owner, view(False), True),
            (owner, view(True), False),
            (anon, public, False),
        ]:
            view_id = parse_qs(urlsplit(url).query)[VIEW_PARAM][0]
            prefix = content_path(view_id) + "__notemora/"
            runtime = actor.get(prefix + "runtime.js")
            assert runtime.status_code == 200
            assert "__CONFIG_OBJECT__" not in runtime.text
            assert json.dumps(view_id) in runtime.text
            assert "no-store" in runtime.headers["cache-control"]
            assert "javascript" in runtime.headers["content-type"]
            assert actor.get(prefix + "sdk/missing.js").status_code == 404
            loader = actor.get(prefix + "widget.js")
            source = actor.get(prefix + "sdk/review.js")
            if widget:
                assert loader.status_code == source.status_code == 200
                assert project["id"] in loader.text and prefix + "sdk/review.js" in loader.text
                assert "initReview" in source.text
                assert anon.get(prefix + "sdk/review.js").status_code == 401
            else:
                assert loader.status_code == source.status_code == 404
