"""Журналы доступа не должны сохранять ссылки на закрытые ресурсы."""

import logging

import pytest
from review_platform.cli import PrivateAccessLog


@pytest.mark.parametrize(
    ("target", "expected"),
    [
        ("/api/auth/keycloak/callback?code=private", "/api/auth/keycloak/callback"),
        ("/sites/demo?__notemora_view=private", "/sites/demo"),
        ("/__notemora/content/private/index.html", "/__notemora/content/"),
        ("/readyz", "/readyz"),
    ],
)
def test_access_log(target: str, expected: str) -> None:
    """Сохраняет метод и статус, скрывая идентификаторы просмотра."""
    args = ("localhost", "GET", target, "1.1", 200)
    record = logging.LogRecord("access", logging.INFO, "", 0, "", args, None)
    assert PrivateAccessLog().filter(record)
    assert record.args == ("localhost", "GET", expected, "1.1", 200)
