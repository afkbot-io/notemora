import pytest
from review_platform.keycloak import require_service_role


@pytest.mark.parametrize("claims", [{}, {"service_roles": "access"}, {"service_roles": ["other"]}])
def test_configured_service_role_rejects_missing_or_invalid_claims(claims):
    with pytest.raises(ValueError):
        require_service_role(claims, "access")


def test_service_role_grants_access_only_when_expected():
    require_service_role({"service_roles": ["access"]}, "access")
    require_service_role({}, "")


def test_identity_provider_contract(monkeypatch):
    """Проверяет вход с локальным ключом и синтетическим ответом без реального провайдера."""
    import time

    import httpx
    import jwt
    from cryptography.hazmat.primitives.asymmetric import rsa
    from review_platform import keycloak

    issuer = "https://id.example.test/realms/test"
    keycloak.validate_config(issuer, "cabinet", "fixture", True)
    with pytest.raises(ValueError):
        keycloak.validate_config("http://localhost/realms/test", "cabinet", "fixture", True)
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key(), as_dict=True)
    now = int(time.time())
    claims = dict(
        iss=issuer,
        aud="cabinet",
        sub="member",
        nonce="fixture",
        iat=now,
        exp=now + 120,
        service_roles=["access"],
    )

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/token"):
            return httpx.Response(
                200,
                json={
                    "id_token": jwt.encode(
                        claims, private, algorithm="RS256", headers={"kid": "fixture"}
                    )
                },
            )
        assert request.url.path.endswith("/certs")
        return httpx.Response(200, json={"keys": [dict(public, kid="fixture")]})

    client = httpx.Client
    monkeypatch.setattr(
        keycloak.httpx,
        "Client",
        lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs),
    )

    def login(nonce: str) -> str:
        return keycloak.subject_for_code(
            issuer, "cabinet", "fixture", "https://testserver", "test", nonce, "test", "access"
        )

    assert login("fixture") == "member"
    with pytest.raises(ValueError, match="не соответствует"):
        login("other")
    claims["aud"] = ["cabinet", "other"]
    with pytest.raises(ValueError, match="не соответствует"):
        login("fixture")
    claims["azp"] = "other"
    with pytest.raises(ValueError, match="не соответствует"):
        login("fixture")
    claims["azp"] = "cabinet"
    assert login("fixture") == "member"
    claims["service_roles"] = []
    with pytest.raises(keycloak.ServiceAccessDenied):
        login("fixture")
