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
