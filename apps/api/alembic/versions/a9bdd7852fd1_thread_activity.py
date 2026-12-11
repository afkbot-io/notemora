"""Индекс для поиска последнего активного сообщения обсуждения."""

from alembic import op

revision = "a9bdd7852fd1"
down_revision = "91d58bc2074e"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index("ix_comments_thread_created_at", "comments", ["thread_id", "created_at"])
    op.drop_index("ix_comments_thread_id", table_name="comments")


def downgrade():
    op.create_index("ix_comments_thread_id", "comments", ["thread_id"])
    op.drop_index("ix_comments_thread_created_at", table_name="comments")
