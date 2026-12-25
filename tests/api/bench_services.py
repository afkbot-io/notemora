"""Явный локальный прогон с одноразовыми контейнерами Keycloak и Moto S3 без рабочих данных."""

import json
import secrets
import subprocess
import time
from collections.abc import Iterator
from contextlib import contextmanager
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from review_platform.storage import Storage


@contextmanager
def service(port: int, health: str, *args: str) -> Iterator[str]:
    """Доступ только по случайному порту loopback, контейнер без постоянного тома."""
    container = subprocess.check_output(
        ["docker", "run", "--rm", "-d", "-p", f"127.0.0.1::{port}", *args], text=True
    ).strip()
    try:
        address = subprocess.check_output(
            ["docker", "port", container, str(port)], text=True
        ).strip()
        assert address.startswith("127.0.0.1:")
        url = "http://" + address
        with httpx.Client(timeout=2, trust_env=False) as client:
            for _ in range(120):
                try:
                    if client.get(url + health).is_success:
                        break
                except httpx.TransportError:
                    pass
                time.sleep(0.5)
            else:
                raise RuntimeError("Тестовый сервис не запустился")
        yield url
    finally:
        subprocess.run(
            ["docker", "stop", "-t", "3", container], check=False, stdout=subprocess.DEVNULL
        )


def test_s3(api, monkeypatch):
    """Проверяет запись, чтение, удаление и повторное чтение отсутствующего ключа."""
    _, app = api
    import boto3

    key = secrets.token_hex(10)
    secret = secrets.token_hex(24)
    monkeypatch.setattr(boto3, "DEFAULT_SESSION", None)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", key)
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", secret)
    monkeypatch.delenv("AWS_SESSION_TOKEN", raising=False)
    with service(5000, "/", "motoserver/moto:5.1.12") as url:
        settings = app.state.settings.model_copy(
            update={"s3_endpoint_url": url, "s3_bucket": "notemora-test", "s3_region": "us-east-1"}
        )
        store = Storage(settings)
        store.s3.create_bucket(Bucket=settings.s3_bucket)
        id_ = str(uuid4())
        store.put(id_, b"test")
        assert store.get(id_) == b"test"
        store.delete(id_)
        with pytest.raises(FileNotFoundError):
            store.get(id_)


def test_real_login(api, tmp_path):
    """Две независимые сессии проверяют привязку и повторный вход через локальный realm."""
    _, app = api
    settings = app.state.settings
    password = secrets.token_urlsafe(24)
    secret = secrets.token_urlsafe(24)
    realm = tmp_path / "fixture-realm.json"
    realm.write_text(
        json.dumps(
            {
                "realm": "fixture",
                "enabled": True,
                "sslRequired": "none",
                "clients": [
                    {
                        "clientId": "notemora",
                        "enabled": True,
                        "publicClient": False,
                        "secret": secret,
                        "redirectUris": [settings.web_origin + "/api/auth/keycloak/callback"],
                    }
                ],
                "users": [
                    {
                        "username": "fixture",
                        "email": "fixture@example.test",
                        "firstName": "Test",
                        "lastName": "User",
                        "emailVerified": True,
                        "enabled": True,
                        "credentials": [
                            {"type": "password", "value": password, "temporary": False}
                        ],
                    }
                ],
            }
        )
    )
    with service(
        8080,
        "/realms/fixture/.well-known/openid-configuration",
        "-v",
        f"{realm}:/opt/keycloak/data/import/fixture-realm.json:ro",
        "quay.io/keycloak/keycloak:26.8.2",
        "start-dev",
        "--import-realm",
    ) as url:
        settings.keycloak_issuer = url + "/realms/fixture"
        settings.keycloak_client_id = "notemora"
        settings.keycloak_client_secret = SecretStr(secret)
        for initial in (True, False):
            with TestClient(
                app, headers={"Origin": settings.web_origin}, follow_redirects=False
            ) as browser:
                start = browser.get("/api/auth/keycloak/login")
                result = subprocess.run(
                    ["node", "scripts/check-local-login.mjs"],
                    input=json.dumps({"password": password, "url": start.headers["location"]}),
                    text=True,
                    capture_output=True,
                    timeout=35,
                )
                if result.returncode:
                    raise RuntimeError("Не удалось пройти форму тестового Keycloak")
                callback = urlsplit(result.stdout.strip())
                response = browser.get(callback.path + "?" + callback.query)
                if initial:
                    assert response.headers["location"] == "/?keycloak=link"
                    assert browser.post(
                        "/api/auth/login",
                        json={
                            "email": "owner@example.test",
                            "password": "Synthetic-test-password-42",
                            "linkKeycloak": True,
                        },
                    ).is_success
                assert browser.get("/api/auth/me").is_success
