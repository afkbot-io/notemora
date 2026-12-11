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
    for name in ("favicon.svg", "favicon.ico", "apple-touch-icon.png", "social-card.png"):
        (tmp_path / name).write_bytes((source / "public" / name).read_bytes())
    settings = Settings(
        web_dist=tmp_path, environment="test", web_origin="https://review.example.test"
    )
    with TestClient(create_app(settings)) as client:
        for path in ("/", "/sites", "/projects", "/people", "/tokens", "/activate", "/authorize"):
            response = client.get(path + "?private=sample")
            assert response.status_code == 200
            assert 'property="og:site_name" content="Notemora"' in response.text
            assert 'property="og:url" content="https://review.example.test/"' in response.text
            assert (
                'property="og:image" content="https://review.example.test/social-card.png"'
                in response.text
            )
            assert "sample" not in response.text

        for name in ("favicon.svg", "favicon.ico", "apple-touch-icon.png", "social-card.png"):
            assert client.head("/" + name).status_code == 200
        assert client.get("/social-card.png").headers["content-type"] == "image/png"
        assert client.get("/missing.png").status_code == 404
