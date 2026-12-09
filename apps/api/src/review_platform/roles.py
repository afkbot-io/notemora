"""Роли проекта и совместимость со старыми членствами."""

from typing import Literal, get_args

ProjectRole = Literal["guest", "member", "moderator", "owner"]
PROJECT_ROLES = get_args(ProjectRole)


def can_manage_project(role: str) -> bool:
    """Разрешает команде и администраторам управлять содержимым и настройками."""
    return role in {"member", "moderator", "owner"}
