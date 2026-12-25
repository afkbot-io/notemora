"""Состав проекта и проверка разрешённых адресов."""

from urllib.parse import urlsplit

from pydantic import (
    Field,
    field_validator,
)

from .roles import ProjectRole
from .schemas import ShortText, Wire


def clean_origin(value: str) -> str:
    """Нормализует точный HTTPS origin; HTTP разрешён только для loopback."""
    if len(value) > 400 or "\x00" in value:
        raise ValueError("Origin слишком длинный или содержит NUL")
    parts = urlsplit(value)
    if (
        parts.scheme not in {"https", "http"}
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.path not in {"", "/"}
        or parts.query
        or parts.fragment
    ):
        raise ValueError("Нужен origin без пути, query и логина")
    if parts.scheme == "http" and parts.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("HTTP разрешён только на loopback")
    host = parts.hostname.encode("idna").decode().lower()
    if ":" in host:
        host = "[" + host + "]"
    port = parts.port
    suffix = f":{port}" if port and port != (443 if parts.scheme == "https" else 80) else ""
    return f"{parts.scheme}://{host}{suffix}"


class ProjectCreate(Wire):
    name: ShortText
    origins: list[str] = Field(default_factory=list, max_length=30)

    @field_validator("origins")
    @classmethod
    def allowed_origins(cls, values: list[str]) -> list[str]:
        return sorted({clean_origin(value) for value in values})


class MemberCreate(Wire):
    email: str = Field(max_length=254)
    role: ProjectRole = "member"


class MemberRoleUpdate(Wire):
    role: ProjectRole
