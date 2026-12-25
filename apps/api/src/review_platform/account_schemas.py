"""Контракты учётных записей, сеансов и прав токена."""

import re
from typing import Annotated, Literal, get_args
from uuid import UUID

from pydantic import (
    Field,
    StrictInt,
    StringConstraints,
    field_validator,
    model_validator,
)

from .roles import ProjectRole
from .schemas import ShortText, Wire

Scope = Literal["comments:read", "comments:write", "screenshots:read", "sites:publish"]


class UserCreate(Wire):
    email: str = Field(max_length=254)
    name: ShortText
    project_id: UUID | None = None
    project_role: ProjectRole = "member"

    @field_validator("email")
    @classmethod
    def email_address(cls, value: str) -> str:
        value = value.strip().casefold()
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
            raise ValueError("Укажите email")
        return value


class Login(Wire):
    email: str = Field(max_length=254)
    password: str = Field(min_length=1, max_length=128)
    link_keycloak: bool = False


class Activate(Wire):
    token: str = Field(min_length=20, max_length=200)
    password: str = Field(min_length=12, max_length=128)


class TokenCreate(Wire):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    project_access: Literal["selected", "all"] = "selected"
    project_ids: list[UUID] = Field(default_factory=list, max_length=50)
    scopes: list[Scope] = Field(min_length=1, max_length=len(get_args(Scope)))
    expires_in_days: StrictInt = Field(default=30, ge=1, le=365)

    @model_validator(mode="after")
    def check_project_access(self):
        if self.project_access == "all" and self.project_ids:
            raise ValueError("Для доступа ко всем проектам список проектов должен быть пустым")
        if self.project_access == "selected" and not self.project_ids:
            raise ValueError("Выберите хотя бы один проект")
        return self


class Authorize(Wire):
    project_id: UUID
    origin: str = Field(max_length=400)
    challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class Exchange(Wire):
    project_id: UUID
    origin: str = Field(max_length=400)
    code: str = Field(min_length=20, max_length=200)
    verifier: str = Field(pattern=r"^[A-Za-z0-9._~-]{43,128}$")


class UserState(Wire):
    active: bool


class UserRoleUpdate(Wire):
    owner: bool = Field(strict=True)
