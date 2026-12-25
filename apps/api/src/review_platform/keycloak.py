"""Проверка ответа общего сервера Keycloak."""

import base64
import hashlib
import hmac
import json
from secrets import token_urlsafe
from urllib.parse import quote, unquote, urlencode, urlsplit

import httpx
import jwt

CALLBACK_PATH = "/api/auth/keycloak/callback"
FLOW_SECONDS = 600
TOKEN_BYTES = 32
TOKEN_LENGTH = len(base64.urlsafe_b64encode(bytes(TOKEN_BYTES)).rstrip(b"="))


def validate_config(issuer: str, client_id: str, secret: str, production: bool) -> None:
    if not any((issuer, client_id, secret)):
        return
    url = urlsplit(issuer)
    if (
        not all((issuer, client_id, secret))
        or not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
        or url.path.split("/")[-2:-1] != ["realms"]
        or len(issuer) > 512
        or issuer.endswith("/")
        or (
            url.scheme != "https"
            and not (
                not production
                and url.scheme == "http"
                and url.hostname in {"localhost", "127.0.0.1", "::1"}
            )
        )
    ):
        raise ValueError(
            "Для Keycloak задайте адрес realm без завершающего слеша, ID и секрет клиента"
        )


def random_token() -> str:
    return token_urlsafe(TOKEN_BYTES)


def local_target(raw: str) -> str:
    decoded = unquote(raw)
    if (
        len(raw) > 4000
        or not raw.startswith("/")
        or decoded.startswith("//")
        or "\\" in decoded
        or any(ord(char) < 32 or ord(char) == 127 for char in decoded)
        or urlsplit(decoded).path.split("/")[1:2] == ["api"]
        or any(part in {".", ".."} for part in urlsplit(decoded).path.split("/"))
    ):
        return "/"
    return quote(raw, safe="/%?#=&:;@!$'()*+,~-._")


def with_status(target: str, status: str) -> str:
    path, _, rest = target.partition("#")
    query = "keycloak=" + status
    return path + ("&" if "?" in path else "?") + query + ("#" + rest if rest else "")


def authorization_url(
    issuer: str, client_id: str, origin: str, state: str, nonce: str, verifier: str
) -> str:
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    )
    return (
        issuer
        + "/protocol/openid-connect/auth?"
        + urlencode(
            {
                "client_id": client_id,
                "redirect_uri": origin + CALLBACK_PATH,
                "response_type": "code",
                "scope": "openid",
                "state": state,
                "nonce": nonce,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            }
        )
    )


def response_json(client: httpx.Client, method: str, url: str, **kwargs):
    with client.stream(method, url, **kwargs) as response:
        response.raise_for_status()
        data = bytearray()
        for chunk in response.iter_bytes():
            data.extend(chunk)
            if len(data) > 64 * 1024:
                raise ValueError("Ответ Keycloak слишком большой")
    result = json.loads(data)
    if not isinstance(result, dict):
        raise ValueError("Неверный формат ответа Keycloak")
    return result


class ServiceAccessDenied(ValueError):
    """В токене отсутствует право входа в этот сервис."""


def require_service_role(claims: dict, role: str) -> None:
    if role:
        roles = claims.get("service_roles")
        if not isinstance(roles, list) or role not in roles:
            raise ServiceAccessDenied("В Keycloak не назначен доступ к Notemora")


def subject_for_code(
    issuer: str,
    client_id: str,
    secret: str,
    origin: str,
    code: str,
    nonce: str,
    verifier: str,
    access_role: str = "",
) -> str:
    with httpx.Client(timeout=5, follow_redirects=False, trust_env=False) as client:
        endpoint = issuer + "/protocol/openid-connect/"
        tokens = response_json(
            client,
            "POST",
            endpoint + "token",
            auth=(client_id, secret),
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": origin + CALLBACK_PATH,
                "code_verifier": verifier,
            },
        )
        id_token = tokens.get("id_token")
        if not isinstance(id_token, str):
            raise ValueError("Keycloak не вернул ID token")
        header = jwt.get_unverified_header(id_token)
        kid = header.get("kid")
        if header.get("alg") != "RS256" or not isinstance(kid, str) or not kid:
            raise ValueError("Неверный тип подписи Keycloak")
        keys = response_json(client, "GET", endpoint + "certs").get("keys")
        candidates = [
            key
            for key in (keys if isinstance(keys, list) else [])
            if isinstance(key, dict)
            and key.get("kid") == kid
            and key.get("kty") == "RSA"
            and key.get("alg", "RS256") == "RS256"
            and key.get("use", "sig") == "sig"
        ]
        if len(candidates) != 1:
            raise ValueError("Ключ подписи Keycloak недоступен")
    claims = jwt.decode(
        id_token,
        jwt.PyJWK.from_dict(candidates[0], algorithm="RS256"),
        algorithms=["RS256"],
        issuer=issuer,
        audience=client_id,
        leeway=30,
        options={"require": ["iss", "sub", "aud", "exp", "iat", "nonce"]},
    )
    return _verified_subject(claims, nonce, client_id, access_role)


def _verified_subject(
    claims: dict[str, object], nonce: str, client_id: str, access_role: str
) -> str:
    """Сверяет данные уже проверенного ID-токена с исходной попыткой входа и ролью."""
    actual_nonce, subject, audience = claims["nonce"], claims["sub"], claims["aud"]
    if (
        not isinstance(actual_nonce, str)
        or not actual_nonce.isascii()
        or not hmac.compare_digest(actual_nonce, nonce)
        or not isinstance(subject, str)
        or not 1 <= len(subject) <= 255
        or not subject.isascii()
        or not all(33 <= ord(c) <= 126 for c in subject)
        or (
            ("azp" in claims or isinstance(audience, list) and len(audience) > 1)
            and claims.get("azp") != client_id
        )
    ):
        raise ValueError("ID token Keycloak не соответствует запросу")
    require_service_role(claims, access_role)
    return subject
