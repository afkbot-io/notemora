"""Настраиваемая история публикаций, объём сборок и повторы запросов CI."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "d315e245ea71"
down_revision = "b2c93b868fd1"
branch_labels = None
depends_on = None

versions = "published_site_versions"


def upgrade():
    """Сохраняет прежний срок и один раз считает размер существующих файлов."""
    op.add_column("projects", sa.Column("site_quotas", JSONB()))
    op.add_column(
        versions, sa.Column("retention_days", sa.Integer(), nullable=False, server_default="30")
    )
    op.add_column(
        versions, sa.Column("size_bytes", sa.Integer(), nullable=False, server_default="0")
    )
    op.add_column(versions, sa.Column("release_tag", sa.String(80)))
    op.add_column(versions, sa.Column("request_key", sa.String(160)))
    op.add_column(versions, sa.Column("request_digest", sa.String(64)))
    op.create_index(
        "ix_site_version_request",
        versions,
        ["request_key"],
        postgresql_where=sa.text("request_key IS NOT NULL"),
    )
    op.execute("""
        UPDATE published_site_versions v SET size_bytes = sizes.bytes
        FROM (SELECT site_id, version, SUM(octet_length(content)) AS bytes
              FROM published_site_files GROUP BY site_id, version) sizes
        WHERE v.site_id = sizes.site_id AND v.version = sizes.version
    """)


def downgrade():
    """Сохраняет архивы и возвращает прежнюю политику очистки."""
    op.drop_index("ix_site_version_request", table_name=versions)
    for name in ("request_digest", "request_key", "release_tag", "size_bytes", "retention_days"):
        op.drop_column(versions, name)
    op.drop_column("projects", "site_quotas")
