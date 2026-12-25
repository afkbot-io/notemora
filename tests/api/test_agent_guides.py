from fastapi.testclient import TestClient
from review_platform.app import create_app
from review_platform.config import Settings


def test_agent_guides_are_public_text_and_tokens_are_a_cabinet_route(tmp_path):
    (tmp_path / "index.html").write_text("<html>cabinet</html>")
    (tmp_path / "agents.md").write_text("# MCP")
    skill = tmp_path / "skills" / "notemora"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: notemora\n---\n")
    settings = Settings(web_dist=tmp_path, environment="test", web_origin="http://testserver")
    with TestClient(create_app(settings)) as client:
        for path, content in (
            ("/agents.md", "# MCP"),
            ("/skills/notemora/SKILL.md", "---\nname: notemora\n---\n"),
        ):
            response = client.get(path)
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/plain")
            assert "set-cookie" not in response.headers
            assert response.text == content
        assert client.get("/tokens").text == "<html>cabinet</html>"


def test_brand_metadata_uses_configured_origin_and_keeps_cabinet_paths(tmp_path):
    from pathlib import Path

    source = Path(__file__).resolve().parents[2] / "apps/web"
    (tmp_path / "index.html").write_bytes((source / "index.html").read_bytes())
    for name in (
        "favicon.svg",
        "favicon.ico",
        "apple-touch-icon.png",
        "social-card.png",
        "manifest.webmanifest",
        "sw.js",
    ):
        (tmp_path / name).write_bytes((source / "public" / name).read_bytes())
    settings = Settings(
        web_dist=tmp_path, environment="test", web_origin="https://review.example.test"
    )
    with TestClient(create_app(settings)) as client:
        for path in (
            "/",
            "/sites",
            "/projects",
            "/people",
            "/tokens",
            "/activate",
            "/authorize",
            "/appearance",
            "/my-work",
            "/accounts",
            "/groups",
            "/notifications",
        ):
            response = client.get(path + "?private=sample")
            assert response.status_code == 200
            assert 'property="og:site_name" content="Notemora"' in response.text
            assert 'property="og:url" content="https://review.example.test/"' in response.text
            assert (
                'property="og:image" content="https://review.example.test/social-card.png"'
                in response.text
            )
            for key in (
                "type",
                "title",
                "description",
                "locale",
                "image:width",
                "image:height",
                "image:alt",
                "image:type",
            ):
                assert f'property="og:{key}"' in response.text
            assert "sample" not in response.text
            assert (
                'name="twitter:image" content="https://review.example.test/social-card.png"'
                in response.text
            )
            for key in ("title", "description", "image:alt", "card"):
                assert f'name="twitter:{key}"' in response.text

        for name in (
            "favicon.svg",
            "favicon.ico",
            "apple-touch-icon.png",
            "social-card.png",
            "manifest.webmanifest",
            "sw.js",
        ):
            assert client.head("/" + name).status_code == 200
        assert client.get("/social-card.png").headers["content-type"] == "image/png"
        manifest = client.get("/manifest.webmanifest")
        assert "manifest+json" in manifest.headers["content-type"]
        assert manifest.json()["display"] == "standalone"
        assert client.get(manifest.json()["start_url"]).status_code == 200
        assert "javascript" in client.get("/sw.js").headers["content-type"]
        assert client.get("/missing.png").status_code == 404


def test_skill_covers_local_and_remote_publication_and_replies():
    from pathlib import Path

    guide = (
        Path(__file__).resolve().parents[2] / "apps/web/public/skills/notemora/SKILL.md"
    ).read_text()
    for argument in (
        "archive_path",
        "coverPath",
        "notemora-cover.png",
        "files",
        "cursor",
        "nextCursor",
        "parent_comment_id",
        "request_id",
    ):
        assert f"`{argument}`" in guide


def test_static_cache_is_limited_to_versioned_assets(tmp_path):
    """Постоянный кеш допустим только для успешной выдачи файлов с хешем."""
    (tmp_path / "index.html").write_text("<html></html>")
    for name in ("assets/app-abcDef67.js", "assets/plain.js", "sdk/review.js", "sw.js"):
        path = tmp_path / name
        path.parent.mkdir(exist_ok=True)
        path.write_text("void 0")
    settings = Settings(web_dist=tmp_path, environment="test", web_origin="http://testserver")
    with TestClient(create_app(settings)) as client:
        asset = client.get("/assets/app-abcDef67.js")
        assert "immutable" in asset.headers.get("cache-control", "")
        for url in (
            "/assets/plain.js",
            "/assets/missing-abcDef67.js",
            "/sdk/review.js",
            "/sw.js",
            "/",
        ):
            assert "immutable" not in client.get(url).headers.get("cache-control", "")
