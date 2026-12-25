"""Хранение аккаунтов, полномочий и обсуждений; пациентских сущностей здесь нет."""

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from .time import utcnow


def identifier() -> str:
    return str(uuid.uuid4())


class Base(DeclarativeBase):
    pass


class Activity:
    """Время последнего изменения записи, для старых данных возможно отсутствие."""

    updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class User(Activity, Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    name: Mapped[str] = mapped_column(String(160))
    password_hash: Mapped[str] = mapped_column(Text, default="")
    active: Mapped[bool] = mapped_column(Boolean, default=False)
    owner: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Invitation(Base):
    __tablename__ = "invitations"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used: Mapped[bool] = mapped_column(Boolean, default=False)


class Project(Activity, Base):
    site_quotas: Mapped[dict[str, int] | None] = mapped_column(JSONB)
    __tablename__ = "projects"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    name: Mapped[str] = mapped_column(String(160))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ProjectOrigin(Base):
    __tablename__ = "project_origins"
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    origin: Mapped[str] = mapped_column(String(400), primary_key=True, index=True)


class Membership(Activity, Base):
    __tablename__ = "memberships"
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    role: Mapped[str] = mapped_column(String(20), default="member")


class ParticipantGroup(Activity, Base):
    __tablename__ = "participant_groups"
    __table_args__ = (UniqueConstraint("owner_id", "normalized_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(String(120))
    normalized_name: Mapped[str] = mapped_column(String(360))


class GroupMember(Activity, Base):
    __tablename__ = "participant_group_members"
    __table_args__ = (CheckConstraint("role IN ('guest', 'member')"),)

    group_id: Mapped[str] = mapped_column(
        ForeignKey("participant_groups.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[str] = mapped_column(String(20))


class ProjectGroup(Activity, Base):
    __tablename__ = "project_group_access"
    __table_args__ = (CheckConstraint("role IN ('guest', 'member')"),)

    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    group_id: Mapped[str] = mapped_column(
        ForeignKey("participant_groups.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[str] = mapped_column(String(20))


class Credential(Base):
    __tablename__ = "credentials"
    __table_args__ = (
        CheckConstraint(
            "project_access = 'selected' OR "
            "(project_access = 'all' AND kind = 'pat' AND project_ids = '[]'::jsonb)",
            name="ck_credentials_project_access",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(12))
    name: Mapped[str] = mapped_column(String(100), default="")
    csrf: Mapped[str] = mapped_column(String(100), default="")
    project_ids: Mapped[list[str]] = mapped_column(JSONB, default=list)
    project_access: Mapped[str] = mapped_column(String(8), server_default="selected")
    scopes: Mapped[list[str]] = mapped_column(JSONB, default=list)
    origin: Mapped[str] = mapped_column(String(400), default="")
    site_id: Mapped[str | None] = mapped_column(String(36))
    site_version: Mapped[int | None] = mapped_column(Integer)
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("credentials.id", ondelete="CASCADE"), nullable=True
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AuthorizationCode(Base):
    __tablename__ = "authorization_codes"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    parent_id: Mapped[str] = mapped_column(ForeignKey("credentials.id", ondelete="CASCADE"))
    origin: Mapped[str] = mapped_column(String(400))
    challenge: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used: Mapped[bool] = mapped_column(Boolean, default=False)


class KeycloakBinding(Base):
    __tablename__ = "keycloak_bindings"
    __table_args__ = (UniqueConstraint("issuer", "user_id"),)
    issuer: Mapped[str] = mapped_column(Text, primary_key=True)
    subject: Mapped[str] = mapped_column(String(255), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))


class KeycloakFlow(Base):
    __tablename__ = "keycloak_flows"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    browser: Mapped[str] = mapped_column(String(64))
    policy: Mapped[str] = mapped_column(String(64))
    phase: Mapped[str] = mapped_column(String(8))
    target: Mapped[str] = mapped_column(Text)
    nonce: Mapped[str] = mapped_column(String(64), default="")
    verifier: Mapped[str] = mapped_column(String(64), default="")
    subject: Mapped[str | None] = mapped_column(String(255))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class LoginAttempt(Base):
    __tablename__ = "login_attempts"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    failures: Mapped[int] = mapped_column(Integer, default=0)
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class SiteFolder(Activity, Base):
    __tablename__ = "site_folders"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("site_folders.id", ondelete="SET NULL"), index=True
    )
    name: Mapped[str] = mapped_column(String(160))


class PublishedSite(Activity, Base):
    cover_path: Mapped[str | None] = mapped_column(String(32))
    __tablename__ = "published_sites"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("site_folders.id", ondelete="SET NULL"), index=True
    )
    owner_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    name: Mapped[str] = mapped_column(String(160))
    version: Mapped[int] = mapped_column(Integer)
    spa: Mapped[bool] = mapped_column(Boolean)
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    creator_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    share_id: Mapped[str | None] = mapped_column(String(36), unique=True)
    duration_days: Mapped[int] = mapped_column(Integer, server_default="30")

    def active(self) -> bool:
        return self.expires_at is None or self.expires_at > utcnow()


class SiteReview(Activity, Base):
    __tablename__ = "site_reviews"
    __table_args__ = (
        Index(
            "ix_site_reviews_active",
            "site_id",
            unique=True,
            postgresql_where=text("closed_at IS NULL"),
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    site_id: Mapped[str] = mapped_column(
        ForeignKey("published_sites.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(160))
    started_version: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PublishedSiteVersion(Base):
    __table_args__ = (
        Index(
            "ix_site_version_request",
            "request_key",
            postgresql_where=text("request_key IS NOT NULL"),
        ),
    )
    retention_days: Mapped[int] = mapped_column(Integer, server_default="30")
    size_bytes: Mapped[int] = mapped_column(Integer, server_default="0")
    release_tag: Mapped[str | None] = mapped_column(String(80))
    request_key: Mapped[str | None] = mapped_column(String(160))
    request_digest: Mapped[str | None] = mapped_column(String(64))
    thumbnail: Mapped[bytes | None] = mapped_column(deferred=True)
    __tablename__ = "published_site_versions"
    site_id: Mapped[str] = mapped_column(
        ForeignKey("published_sites.id", ondelete="CASCADE"), primary_key=True
    )
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    spa: Mapped[bool] = mapped_column(Boolean)
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class PublishedSiteFile(Base):
    __tablename__ = "published_site_files"
    __table_args__ = (
        ForeignKeyConstraint(
            ["site_id", "version"],
            ["published_site_versions.site_id", "published_site_versions.version"],
            name="published_site_files_version_fkey",
            ondelete="CASCADE",
        ),
    )
    site_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    path: Mapped[str] = mapped_column(String(512), primary_key=True)
    content: Mapped[bytes]


class SiteArchiveUpload(Base):
    __tablename__ = "site_uploads"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    content: Mapped[bytes]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class Thread(Base):
    __tablename__ = "threads"
    __table_args__ = (
        UniqueConstraint("project_id", "surface", "page_key", "anchor_digest"),
        Index(
            "ix_threads_project_site_version",
            "project_id",
            text("(context->>'siteId')"),
            "site_version",
            postgresql_where=text("surface = 'site'"),
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    project_id: Mapped[str] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    surface: Mapped[str] = mapped_column(String(20))
    page_key: Mapped[str] = mapped_column(String(300))
    anchor_digest: Mapped[str] = mapped_column(String(64))
    review_id: Mapped[str | None] = mapped_column(
        ForeignKey("site_reviews.id", ondelete="SET NULL"), index=True
    )
    site_version: Mapped[int | None] = mapped_column(Integer)
    context: Mapped[dict] = mapped_column(JSONB)
    anchor: Mapped[dict] = mapped_column(JSONB)
    assignee_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Comment(Base):
    __tablename__ = "comments"
    __table_args__ = (
        CheckConstraint("status IN ('open', 'fixed', 'confirmed')", name="comments_status_valid"),
        Index("ix_comments_thread_created_at", "thread_id", "created_at"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    thread_id: Mapped[str] = mapped_column(ForeignKey("threads.id", ondelete="CASCADE"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    site_version: Mapped[int | None] = mapped_column(Integer)
    # Связь переживает удаление родителя: у ответа собственный срок хранения.
    parent_comment_id: Mapped[str | None] = mapped_column(String(36))
    status: Mapped[str] = mapped_column(String(20), server_default="open")
    capture_state: Mapped[str] = mapped_column(String(20), default="none")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class ReviewNotification(Base):
    __tablename__ = "review_notifications"
    __table_args__ = (Index("ix_review_notifications_user_created", "user_id", "created_at", "id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    thread_id: Mapped[str] = mapped_column(ForeignKey("threads.id", ondelete="CASCADE"), index=True)
    comment_id: Mapped[str | None] = mapped_column(
        ForeignKey("comments.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Attachment(Base):
    __tablename__ = "attachments"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True
    )
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    comment_id: Mapped[str | None] = mapped_column(
        ForeignKey("comments.id", ondelete="SET NULL"), nullable=True, index=True
    )
    state: Mapped[str] = mapped_column(String(20), default="uploaded")
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    size: Mapped[int] = mapped_column(Integer)
    checksum: Mapped[str] = mapped_column(String(64))
    context: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Operation(Base):
    __tablename__ = "operations"
    __table_args__ = (UniqueConstraint("project_id", "user_id", "request_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=identifier)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    request_id: Mapped[str] = mapped_column(String(36))
    fingerprint: Mapped[str] = mapped_column(String(64))
    comment_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
