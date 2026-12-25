"""Контракты сообщений, ответов и снимков SDK."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field

from .schemas import Body, Wire


class ThreadAssigneeUpdate(Wire):
    assignee_id: UUID | None


class Viewport(Wire):
    width: int = Field(gt=0, le=20000)
    height: int = Field(gt=0, le=20000)


class Context(Wire):
    surface: Literal["app", "storybook", "site"]
    page_key: str = Field(min_length=1, max_length=300)
    page_title: str = Field(min_length=1, max_length=300)
    build: str = Field(default="", max_length=100)
    viewport: Viewport
    locale: str = Field(default="ru", max_length=20)
    url: str = Field(default="", max_length=1500)
    site_path: str | None = Field(default=None, max_length=1800)
    commit_sha: str = Field(default="", max_length=64)


class Anchor(Wire):
    key: str = Field(min_length=1, max_length=1500)
    selector: str = Field(min_length=1, max_length=1500)
    label: str = Field(min_length=1, max_length=160)
    x: float = Field(ge=0, le=1, allow_inf_nan=False)
    y: float = Field(ge=0, le=1, allow_inf_nan=False)


class Message(Wire):
    request_id: UUID
    body: Body
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=2)
    capture_state: Literal["captured", "failed", "none"] = "none"


class Reply(Message):
    mention_id: UUID | None = None
    parent_comment_id: UUID | None = None


class CreateThread(Message):
    context: Context
    anchor: Anchor


class CommentStatusUpdate(Wire):
    mark: Literal["fixed", "confirmed"]
    checked: bool = Field(strict=True)


class CaptureContext(Wire):
    url: str = Field(default="", max_length=1500)
    viewport: Viewport | None = None
    captured_at: datetime | None = None
    device_pixel_ratio: float = Field(default=1, gt=0, le=8, allow_inf_nan=False)
    scroll_x: float = Field(default=0, ge=-1_000_000, le=1_000_000, allow_inf_nan=False)
    scroll_y: float = Field(default=0, ge=-1_000_000, le=1_000_000, allow_inf_nan=False)
    target_visible: bool = False
    method: Literal["dom-render", "manual"] = "manual"
