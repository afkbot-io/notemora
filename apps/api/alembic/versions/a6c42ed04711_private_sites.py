"""Приватные сайты с файлами и ограниченные сессии виджета сайта."""

import sqlalchemy as sa
from alembic import op

revision = "a6c42ed04711"
down_revision = "7d1bf21a9a02"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("credentials", sa.Column("site_id", sa.String(36)))
    op.create_table(
        "published_sites",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "project_id",
            sa.String(36),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("spa", sa.Boolean, nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_published_sites_project_id", "published_sites", ["project_id"])
    op.create_index("ix_published_sites_expires_at", "published_sites", ["expires_at"])
    op.create_table(
        "published_site_files",
        sa.Column(
            "site_id",
            sa.String(36),
            sa.ForeignKey("published_sites.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("path", sa.String(512), primary_key=True),
        sa.Column("content", sa.LargeBinary, nullable=False),
    )


def downgrade() -> None:
    op.drop_table("published_site_files")
    op.drop_table("published_sites")
    op.drop_column("credentials", "site_id")
