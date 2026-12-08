"""Временные ZIP для публикации сайтов через MCP."""

import sqlalchemy as sa
from alembic import op

revision = "d08eab2ae772"
down_revision = "a6c42ed04711"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "site_uploads",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "project_id",
            sa.String(36),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("content", sa.LargeBinary, nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_site_uploads_project_id", "site_uploads", ["project_id"])
    op.create_index("ix_site_uploads_expires_at", "site_uploads", ["expires_at"])


def downgrade() -> None:
    op.drop_table("site_uploads")
