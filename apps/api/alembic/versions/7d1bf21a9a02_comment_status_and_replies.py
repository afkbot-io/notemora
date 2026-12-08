"""Отметки выполнения и прямые ответы на комментарии."""

import sqlalchemy as sa
from alembic import op

revision = "7d1bf21a9a02"
down_revision = "b6b888a3f4a1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("comments", sa.Column("parent_comment_id", sa.String(36), nullable=True))
    op.add_column(
        "comments", sa.Column("status", sa.String(20), nullable=False, server_default="open")
    )
    op.create_check_constraint(
        "comments_status_valid", "comments", "status IN ('open', 'fixed', 'confirmed')"
    )


def downgrade() -> None:
    op.drop_constraint("comments_status_valid", "comments", type_="check")
    op.drop_column("comments", "status")
    op.drop_column("comments", "parent_comment_id")
