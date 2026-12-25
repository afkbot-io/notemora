"""Проверки общего входа и привязки существующих аккаунтов."""

from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
from pydantic import SecretStr
from review_platform import keycloak_routes


def test_keycloak_is_optional(api):
    client, _ = api
    assert client.get("/api/auth/keycloak").json() == {"enabled": False}
    assert client.get("/api/auth/keycloak/login").status_code == 404
    assert client.get("/api/auth/me").is_success


def test_keycloak_proof_links_existing_account_only_after_password(api, project, monkeypatch):
    client, app = api
    settings = app.state.settings
    settings.keycloak_issuer = "https://id.example.test/auth/realms/example"
    settings.keycloak_client_id = "notemora"
    settings.keycloak_client_secret = SecretStr("fixture-secret")
    monkeypatch.setattr(keycloak_routes, "subject_for_code", lambda *args: "existing-subject")
    me = client.get("/api/auth/me").json()["user"]
    email, password = me["email"], "Synthetic-test-password-42"

    def begin(browser):
        result = browser.get(
            "/api/auth/keycloak/login?returnTo=%2Fsites%3Fx%3D1", follow_redirects=False
        )
        assert result.status_code == 303
        params = parse_qs(urlsplit(result.headers["location"]).query)
        assert params["code_challenge_method"] == ["S256"]
        return {"code": "sample", "state": params["state"][0]}

    with TestClient(app, headers=client.headers) as browser:
        state = begin(browser)
        with TestClient(app, headers=client.headers) as other:
            assert (
                other.get(
                    "/api/auth/keycloak/callback", params=state, follow_redirects=False
                ).headers["location"]
                == "/?keycloak=failed"
            )
        callback = browser.get("/api/auth/keycloak/callback", params=state, follow_redirects=False)
        assert callback.headers["location"] == "/sites?x=1&keycloak=link"
        assert browser.get("/api/auth/me").status_code == 401
        result = browser.post(
            "/api/auth/login", json={"email": email, "password": password, "linkKeycloak": True}
        )
        assert result.status_code == 200, result.text
        assert result.json()["user"]["id"] == me["id"]
        assert browser.get("/api/projects").json()[0]["id"] == project["id"]

    with TestClient(app, headers=client.headers) as browser:
        callback = browser.get(
            "/api/auth/keycloak/callback", params=begin(browser), follow_redirects=False
        )
        assert callback.headers["location"] == "/sites?x=1"
        assert browser.get("/api/auth/me").json()["user"]["id"] == me["id"]


def test_timeout_consumes_flow_and_allows_new_login(api, monkeypatch):
    """После таймаута старый state одноразовый, новый вход работает."""
    import httpx

    client, app = api
    settings = app.state.settings
    settings.keycloak_issuer = "https://id.example.test/realms/test"
    settings.keycloak_client_id = "notemora"
    settings.keycloak_client_secret = SecretStr("fixture")

    def timeout(*args):
        raise httpx.ReadTimeout("timeout")

    monkeypatch.setattr(keycloak_routes, "subject_for_code", timeout)
    with TestClient(app, headers=client.headers) as browser:

        def begin():
            result = browser.get("/api/auth/keycloak/login", follow_redirects=False)
            return parse_qs(urlsplit(result.headers["location"]).query)["state"][0]

        def finish(state):
            return browser.get(
                "/api/auth/keycloak/callback",
                params={"state": state, "code": "sample"},
                follow_redirects=False,
            ).headers["location"]

        state = begin()
        assert finish(state) == "/?keycloak=failed"
        monkeypatch.setattr(keycloak_routes, "subject_for_code", lambda *args: "test")
        assert finish(state) == "/?keycloak=failed"
        assert browser.get("/api/auth/me").status_code == 401
        assert finish(begin()) == "/?keycloak=link"
