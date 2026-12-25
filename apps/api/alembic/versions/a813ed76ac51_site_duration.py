"""Настраиваемая длительность публикации, ноль означает бессрочный доступ."""

import sqlalchemy as sa
from alembic import op

revision = "a813ed76ac51"
down_revision = "f064280a4d8c"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "published_sites",
        sa.Column("duration_days", sa.Integer(), nullable=False, server_default="30"),
    )
    op.alter_column("published_sites", "expires_at", nullable=True)


def downgrade():
    # Старая версия приложения удалит такие сборки по возрасту.
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM published_sites WHERE expires_at IS NULL OR expires_at > published_at + interval '720 hours')"
        )
    ):
        raise RuntimeError("Перед откатом завершите публикации со сроком дольше 30 дней от сборки")
    op.alter_column("published_sites", "expires_at", nullable=False)
    op.drop_column("published_sites", "duration_days")
