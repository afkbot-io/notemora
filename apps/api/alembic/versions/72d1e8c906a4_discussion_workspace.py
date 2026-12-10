"""Ответственный обсуждения и очистка файлов после удаления проекта."""

import sqlalchemy as sa
from alembic import op

revision = "72d1e8c906a4"
down_revision = "33db7afbe940"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("threads", sa.Column("assignee_id", sa.String(36), nullable=True))
    op.create_foreign_key(
        "threads_assignee_id_fkey", "threads", "users", ["assignee_id"], ["id"], ondelete="SET NULL"
    )
    op.create_index("ix_threads_assignee_id", "threads", ["assignee_id"])
    op.drop_constraint("attachments_project_id_fkey", "attachments", type_="foreignkey")
    op.alter_column("attachments", "project_id", existing_type=sa.String(36), nullable=True)
    op.create_foreign_key(
        "attachments_project_id_fkey",
        "attachments",
        "projects",
        ["project_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    pending = op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM attachments WHERE project_id IS NULL)")
    )
    if pending:
        raise RuntimeError("Дождитесь фоновой очистки снимков удалённых проектов")
    op.drop_constraint("attachments_project_id_fkey", "attachments", type_="foreignkey")
    op.alter_column("attachments", "project_id", existing_type=sa.String(36), nullable=False)
    op.create_foreign_key(
        "attachments_project_id_fkey",
        "attachments",
        "projects",
        ["project_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.drop_index("ix_threads_assignee_id", table_name="threads")
    op.drop_constraint("threads_assignee_id_fkey", "threads", type_="foreignkey")
    op.drop_column("threads", "assignee_id")
